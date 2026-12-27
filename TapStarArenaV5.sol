// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";

/**
 * @title  TapStarArenaV5
 * @notice Hardened PvP color-invasion game vault for Base.
 *
 * V5 security upgrades over V4:
 *  1. 2-Step Withdrawal Queue (`requestWithdraw` -> wait `withdrawCooldown` -> `executeWithdraw`):
 *     Eliminates the V4 "idle-balance loser front-run" exploit where a player whose prior
 *     cooldown had already expired could call `withdrawAll()` mid-match before `settleMatch()`
 *     landed. Any withdrawal now requires an explicit on-chain request + cooldown wait, giving
 *     in-flight matches guaranteed time to settle first.
 *  2. Pull-over-Push Treasury Fees (`accruedFees` + `withdrawFees()`):
 *     Prevents settlement DoS if the treasury address is a contract that reverts or needs extra gas.
 *  3. Competitive Default House Fee (5% / 500 bps, capped at 10% / 1000 bps).
 *  4. Paused Migration Escape Hatch (`emergencyReturnFunds`):
 *     Allows owner to return user funds back to the user's own address when paused for contract upgrades.
 */
contract TapStarArenaV5 is EIP712, ReentrancyGuard, Ownable, Pausable {
    using ECDSA for bytes32;

    // ============================================================
    //                          CONSTANTS
    // ============================================================

    bytes32 private constant MATCH_TYPEHASH = keccak256(
        "MatchResult(bytes32 matchId,address winner,address loser,uint256 stake,uint256 deadline)"
    );

    bytes32 private constant REFUND_TYPEHASH = keccak256(
        "MatchRefund(bytes32 matchId,address p1,address p2,uint256 stake,uint256 deadline)"
    );

    uint16  public constant MAX_HOUSE_FEE_BPS = 1000;   // 10% hard cap
    uint256 public constant MAX_COOLDOWN      = 1 hours;

    // ============================================================
    //                            STATE
    // ============================================================

    struct WithdrawRequest {
        uint256 amount;     // requested amount (0 = no active request)
        uint256 unlockAt;   // timestamp when executeWithdraw() becomes valid
    }

    mapping(address => uint256)         public balances;
    mapping(address => WithdrawRequest) public withdrawRequests;
    mapping(bytes32 => bool)            public settledMatches;

    address public resultSigner;
    address public treasury;
    uint16  public houseFeeBps;
    uint256 public minStake;
    uint256 public maxStake;
    uint256 public withdrawCooldown;
    uint256 public accruedFees;

    // ============================================================
    //                            EVENTS
    // ============================================================

    event Deposited(address indexed user, uint256 amount, uint256 newBalance);
    event WithdrawRequested(address indexed user, uint256 amount, uint256 unlockAt);
    event WithdrawCancelled(address indexed user);
    event Withdrawn(address indexed user, uint256 amount, uint256 newBalance);
    event FeesWithdrawn(address indexed treasury, uint256 amount);
    event MatchSettled(
        bytes32 indexed matchId,
        address indexed winner,
        address indexed loser,
        uint256 stake,
        uint256 winnerPayout,
        uint256 fee
    );
    event MatchRefunded(
        bytes32 indexed matchId,
        address indexed p1,
        address indexed p2,
        uint256 stake
    );
    event SignerUpdated(address oldSigner, address newSigner);
    event TreasuryUpdated(address oldTreasury, address newTreasury);
    event HouseFeeUpdated(uint16 oldFeeBps, uint16 newFeeBps);
    event StakeLimitsUpdated(uint256 minStake, uint256 maxStake);
    event CooldownUpdated(uint256 oldCooldown, uint256 newCooldown);

    // ============================================================
    //                         CONSTRUCTOR
    // ============================================================

    constructor(address _resultSigner, address _treasury)
        EIP712("TapStarArena", "2")
        Ownable(msg.sender)
    {
        require(_resultSigner != address(0), "signer=0");
        require(_treasury != address(0), "treasury=0");
        resultSigner     = _resultSigner;
        treasury         = _treasury;
        houseFeeBps      = 500;           // 5% default
        minStake         = 0.0001 ether;
        maxStake         = 10 ether;
        withdrawCooldown = 300;           // 5 minutes
    }

    // ============================================================
    //                        USER FUNCTIONS
    // ============================================================

    function deposit() external payable nonReentrant whenNotPaused {
        require(msg.value > 0, "amount=0");
        balances[msg.sender] += msg.value;
        emit Deposited(msg.sender, msg.value, balances[msg.sender]);
    }

    /**
     * @notice Step 1: Queue a withdrawal. Starts the cooldown timer so no in-flight
     *         match can be front-run. Backend matchmaking should reject players who
     *         have a pending withdraw request (`withdrawRequests(addr).amount > 0`).
     */
    function requestWithdraw(uint256 amount) external nonReentrant {
        require(amount > 0, "amount=0");
        require(balances[msg.sender] >= amount, "insufficient");
        uint256 unlockAt = block.timestamp + withdrawCooldown;
        withdrawRequests[msg.sender] = WithdrawRequest({
            amount: amount,
            unlockAt: unlockAt
        });
        emit WithdrawRequested(msg.sender, amount, unlockAt);
    }

    function requestWithdrawAll() external nonReentrant {
        uint256 bal = balances[msg.sender];
        require(bal > 0, "amount=0");
        uint256 unlockAt = block.timestamp + withdrawCooldown;
        withdrawRequests[msg.sender] = WithdrawRequest({
            amount: bal,
            unlockAt: unlockAt
        });
        emit WithdrawRequested(msg.sender, bal, unlockAt);
    }

    function cancelWithdraw() external nonReentrant {
        require(withdrawRequests[msg.sender].amount > 0, "no request");
        delete withdrawRequests[msg.sender];
        emit WithdrawCancelled(msg.sender);
    }

    /**
     * @notice Step 2: Execute a previously requested withdrawal once its cooldown passes.
     *         Intentionally omits `whenNotPaused` so users can always exit if paused.
     */
    function executeWithdraw() external nonReentrant {
        WithdrawRequest memory req = withdrawRequests[msg.sender];
        require(req.amount > 0, "no request");
        require(block.timestamp >= req.unlockAt, "cooldown active");

        uint256 bal = balances[msg.sender];
        uint256 payout = req.amount > bal ? bal : req.amount;
        require(payout > 0, "amount=0");

        delete withdrawRequests[msg.sender];
        balances[msg.sender] = bal - payout;

        (bool ok, ) = msg.sender.call{value: payout}("");
        require(ok, "transfer failed");
        emit Withdrawn(msg.sender, payout, balances[msg.sender]);
    }

    /**
     * @notice Settle a match — winner takes pot minus house fee (accrued via pull pattern).
     */
    function settleMatch(
        bytes32 matchId,
        address winner,
        address loser,
        uint256 stake,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant whenNotPaused {
        require(block.timestamp <= deadline, "expired");
        require(!settledMatches[matchId], "already settled");
        require(winner != address(0) && loser != address(0), "zero addr");
        require(winner != loser, "same player");
        require(stake >= minStake && stake <= maxStake, "stake range");
        require(balances[winner] >= stake, "winner balance");
        require(balances[loser]  >= stake, "loser balance");

        bytes32 structHash = keccak256(abi.encode(
            MATCH_TYPEHASH, matchId, winner, loser, stake, deadline
        ));
        bytes32 digest = _hashTypedDataV4(structHash);
        require(digest.recover(signature) == resultSigner, "bad signature");

        settledMatches[matchId] = true;

        uint256 pot          = stake * 2;
        uint256 fee          = (pot * houseFeeBps) / 10000;
        uint256 winnerPayout = pot - fee;

        balances[loser]  -= stake;
        balances[winner]  = balances[winner] - stake + winnerPayout;
        accruedFees      += fee;

        // Clamp loser's pending withdraw request if it now exceeds their remaining balance
        WithdrawRequest storage loserReq = withdrawRequests[loser];
        if (loserReq.amount > balances[loser]) {
            loserReq.amount = balances[loser];
            if (loserReq.amount == 0) delete withdrawRequests[loser];
        }

        emit MatchSettled(matchId, winner, loser, stake, winnerPayout, fee);
    }

    /**
     * @notice Mark a disputed or abandoned match as refunded (no balance change).
     */
    function refundMatch(
        bytes32 matchId,
        address p1,
        address p2,
        uint256 stake,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant whenNotPaused {
        require(block.timestamp <= deadline, "expired");
        require(!settledMatches[matchId], "already settled");
        require(p1 != address(0) && p2 != address(0), "zero addr");
        require(p1 != p2, "same player");
        require(stake >= minStake && stake <= maxStake, "stake range");

        bytes32 structHash = keccak256(abi.encode(
            REFUND_TYPEHASH, matchId, p1, p2, stake, deadline
        ));
        bytes32 digest = _hashTypedDataV4(structHash);
        require(digest.recover(signature) == resultSigner, "bad signature");

        settledMatches[matchId] = true;
        emit MatchRefunded(matchId, p1, p2, stake);
    }

    // ============================================================
    //                        OWNER FUNCTIONS
    // ============================================================

    function withdrawFees() external nonReentrant onlyOwner {
        uint256 amt = accruedFees;
        require(amt > 0, "no fees");
        accruedFees = 0;
        (bool ok, ) = treasury.call{value: amt}("");
        require(ok, "fee transfer failed");
        emit FeesWithdrawn(treasury, amt);
    }

    /**
     * @notice Migration escape hatch: when paused, owner may push a user's balance
     *         directly back to that user (never to any third party).
     */
    function emergencyReturnFunds(address user) external nonReentrant onlyOwner whenPaused {
        uint256 bal = balances[user];
        require(bal > 0, "amount=0");
        delete withdrawRequests[user];
        balances[user] = 0;
        (bool ok, ) = user.call{value: bal}("");
        require(ok, "transfer failed");
        emit Withdrawn(user, bal, 0);
    }

    function setSigner(address newSigner) external onlyOwner {
        require(newSigner != address(0), "signer=0");
        emit SignerUpdated(resultSigner, newSigner);
        resultSigner = newSigner;
    }

    function setTreasury(address newTreasury) external onlyOwner {
        require(newTreasury != address(0), "treasury=0");
        emit TreasuryUpdated(treasury, newTreasury);
        treasury = newTreasury;
    }

    function setHouseFee(uint16 newFeeBps) external onlyOwner {
        require(newFeeBps <= MAX_HOUSE_FEE_BPS, "fee too high");
        emit HouseFeeUpdated(houseFeeBps, newFeeBps);
        houseFeeBps = newFeeBps;
    }

    function setStakeLimits(uint256 _minStake, uint256 _maxStake) external onlyOwner {
        require(_minStake > 0 && _maxStake >= _minStake, "bad range");
        minStake = _minStake;
        maxStake = _maxStake;
        emit StakeLimitsUpdated(_minStake, _maxStake);
    }

    function setCooldown(uint256 newCooldown) external onlyOwner {
        require(newCooldown <= MAX_COOLDOWN, "too long");
        emit CooldownUpdated(withdrawCooldown, newCooldown);
        withdrawCooldown = newCooldown;
    }

    function pause()   external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }

    // ============================================================
    //                          VIEWS
    // ============================================================

    function getMatchDigest(
        bytes32 matchId, address winner, address loser, uint256 stake, uint256 deadline
    ) external view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(
            MATCH_TYPEHASH, matchId, winner, loser, stake, deadline
        )));
    }

    function getRefundDigest(
        bytes32 matchId, address p1, address p2, uint256 stake, uint256 deadline
    ) external view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(
            REFUND_TYPEHASH, matchId, p1, p2, stake, deadline
        )));
    }

    function cooldownRemaining(address user) external view returns (uint256) {
        WithdrawRequest memory req = withdrawRequests[user];
        if (req.amount == 0 || block.timestamp >= req.unlockAt) return 0;
        return req.unlockAt - block.timestamp;
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function contractBalance() external view returns (uint256) {
        return address(this).balance;
    }

    receive() external payable { revert("use deposit()"); }
}
