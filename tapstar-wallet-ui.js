// ═══════════════════════════════════════════════════════════════════
//   TAPSTAR · WALLET UI BRIDGE  (Phase 2 — Hardened & Polished)
//   Listens to TapStarWallet events and updates the lobby DOM.
//   Renders deposit/withdraw modals, live cooldown pill, and tx toasts.
// ═══════════════════════════════════════════════════════════════════

(function () {
  'use strict';

  function whenReady(fn) {
    const term = () => {
      if (document.readyState !== 'loading' && window.TapStarWallet) fn();
      else setTimeout(term, 50);
    };
    term();
  }

  function fmtCooldown(secs) {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
  }

  function fmtMoney(eth) {
    if (typeof window.formatCurrency === 'function') return window.formatCurrency(eth);
    return (parseFloat(eth) || 0).toFixed(4) + ' ETH';
  }

  whenReady(() => {
    const W = window.TapStarWallet;

    function buildWalletCard() {
      const host = document.querySelector('.wallet-row');
      if (!host) return null;

      const card = document.createElement('div');
      card.className = 'ts-wallet-card disconnected';
      card.id = 'tsWalletCard';
      card.innerHTML = `
        <div class="ts-wallet-row">
          <div class="ts-wallet-label">// WALLET STATUS · BASE MAINNET</div>
          <div class="ts-wallet-value gold" id="tsAddrDisplay">NOT CONNECTED</div>
        </div>
        <div class="ts-wallet-actions">
          <button class="ts-walbtn connect" id="tsConnectBtn">CONNECT WALLET</button>
        </div>
      `;
      host.replaceWith(card);
      return card;
    }

    function buildModals() {
      if (document.getElementById('tsModalDeposit')) return;
      const wrap = document.createElement('div');
      wrap.innerHTML = `
        <div class="ts-modal" id="tsModalDeposit">
          <div class="ts-modal-box">
            <div class="ts-modal-title">DEPOSIT TO HAND</div>
            <div class="ts-modal-sub">Move ETH from your Base wallet into your in-game Hand.<br>Amounts are always entered in <strong>ETH</strong>.</div>
            <div class="ts-modal-balances">
              <div class="ts-mb-cell"><div class="ts-mb-label">WALLET</div><div class="ts-mb-val" id="tsDepWallet">—</div></div>
              <div class="ts-mb-cell"><div class="ts-mb-label">HAND</div><div class="ts-mb-val cyan" id="tsDepHand">—</div></div>
            </div>
            <div class="ts-modal-presets" id="tsDepPresets">
              <button class="ts-preset" data-amt="0.001">0.001 ETH</button>
              <button class="ts-preset" data-amt="0.005">0.005 ETH</button>
              <button class="ts-preset" data-amt="0.01">0.01 ETH</button>
              <button class="ts-preset" data-amt="0.05">0.05 ETH</button>
              <button class="ts-preset" data-amt="0.1">0.1 ETH</button>
            </div>
            <div>
              <div class="ts-input-group">
                <input type="number" class="ts-modal-input" id="tsDepAmount" placeholder="0.0000" step="0.0001" min="0">
                <span class="ts-input-unit">ETH</span>
              </div>
              <div class="ts-modal-sub" id="tsDepUsdHint" style="margin-top:8px; color:var(--gold);">≈ $0.00 USD</div>
            </div>
            <div class="ts-modal-error" id="tsDepError"></div>
            <div class="ts-modal-actions">
              <button class="ts-walbtn" onclick="window.TapStarUI.closeModal('tsModalDeposit')">CANCEL</button>
              <button class="ts-walbtn gold" id="tsDepGo">CONFIRM DEPOSIT</button>
            </div>
          </div>
        </div>
        <div class="ts-modal" id="tsModalWithdraw">
          <div class="ts-modal-box">
            <div class="ts-modal-title">WITHDRAW FROM HAND</div>
            <div class="ts-modal-sub">Move ETH from your in-game Hand back to your wallet.<br>Amounts are always entered in <strong>ETH</strong>.</div>
            <div class="ts-cooldown-banner" id="tsWdrCooldown" style="display:none">
              <span class="ts-cooldown-icon">⏳</span>
              COOLDOWN ACTIVE — AVAILABLE IN <span id="tsWdrCooldownTimer">—</span>
            </div>
            <div class="ts-modal-balances">
              <div class="ts-mb-cell"><div class="ts-mb-label">WALLET</div><div class="ts-mb-val" id="tsWdrWallet">—</div></div>
              <div class="ts-mb-cell"><div class="ts-mb-label">HAND</div><div class="ts-mb-val cyan" id="tsWdrHand">—</div></div>
            </div>
            <div>
              <div class="ts-input-group">
                <input type="number" class="ts-modal-input" id="tsWdrAmount" placeholder="0.0000" step="0.0001" min="0">
                <span class="ts-input-unit">ETH</span>
              </div>
              <div class="ts-modal-sub" id="tsWdrUsdHint" style="margin-top:8px; color:var(--gold);">≈ $0.00 USD</div>
            </div>
            <div class="ts-modal-error" id="tsWdrError"></div>
            <div class="ts-modal-actions">
              <button class="ts-walbtn" onclick="window.TapStarUI.closeModal('tsModalWithdraw')">CANCEL</button>
              <button class="ts-walbtn danger" id="tsWdrAllGo">WITHDRAW ALL</button>
              <button class="ts-walbtn gold" id="tsWdrGo">WITHDRAW</button>
            </div>
          </div>
        </div>
        <div class="ts-tx-toast" id="tsTxToast"></div>
      `;
      document.body.appendChild(wrap);
    }

    function buildNetworkWarn() {
      const old = document.getElementById('networkWarn');
      if (old) {
        old.className = 'ts-net-warn';
        old.id = 'tsNetWarn';
        old.innerHTML = '<span>⚠ WRONG NETWORK — SWITCH TO BASE MAINNET</span> <button class="ts-walbtn danger" id="tsSwitchChainBtn" style="margin-left:10px;padding:4px 10px;">SWITCH NOW</button>';
        old.querySelector('#tsSwitchChainBtn')?.addEventListener('click', () => W.switchToBase?.());
      }
    }

    function renderWalletCard(s) {
      const card = document.getElementById('tsWalletCard');
      if (!card) return;

      const headerBtn = document.getElementById('lobbyWalletBtn');

      if (!s.connected) {
        card.className = 'ts-wallet-card disconnected';
        card.innerHTML = `
          <div class="ts-wallet-row">
            <div class="ts-wallet-label">// WALLET STATUS · BASE MAINNET</div>
            <div class="ts-wallet-value gold">NOT CONNECTED</div>
          </div>
          <div class="ts-wallet-actions">
            <button class="ts-walbtn connect" id="tsConnectBtn">CONNECT WALLET</button>
          </div>
        `;
        document.getElementById('tsConnectBtn').onclick = () => W.connect();

        if (headerBtn) {
          headerBtn.classList.remove('connected', 'ts-addr');
          headerBtn.textContent = '[ CONNECT WALLET ]';
          headerBtn.onclick = () => W.connect();
        }
        return;
      }

      const cooldownBadge = s.cooldownSecs > 0
        ? `<span class="ts-cd-pill" title="Withdrawal cooldown active">⏳ ${fmtCooldown(s.cooldownSecs)}</span>`
        : '';

      card.className = 'ts-wallet-card';
      card.innerHTML = `
        <div class="ts-wallet-row">
          <div class="ts-wallet-label"><span class="ts-chain-dot"></span>BASE · ${s.addressShort}</div>
          <div class="ts-wallet-value gold">${fmtMoney(s.walletEth)}</div>
        </div>
        <div class="ts-wallet-row">
          <div class="ts-wallet-label">IN-GAME HAND ${cooldownBadge}</div>
          <div class="ts-wallet-value cyan">${fmtMoney(s.handEth)}</div>
        </div>
        <div class="ts-wallet-actions">
          <button class="ts-walbtn gold" id="tsBtnDeposit">+ DEPOSIT</button>
          <button class="ts-walbtn" id="tsBtnWithdraw">↓ WITHDRAW</button>
          <button class="ts-walbtn danger" id="tsBtnDisconnect" title="Disconnect wallet">✕</button>
        </div>
      `;
      document.getElementById('tsBtnDeposit').onclick    = () => openDepositModal();
      document.getElementById('tsBtnWithdraw').onclick   = () => openWithdrawModal();
      document.getElementById('tsBtnDisconnect').onclick = () => W.disconnect();

      if (headerBtn) {
        headerBtn.classList.add('connected', 'ts-addr');
        headerBtn.textContent = '[ ' + s.addressShort + ' ]';
        headerBtn.onclick = () => openWithdrawModal();
      }
    }

    function renderNetworkWarn(s) {
      const w = document.getElementById('tsNetWarn');
      if (!w) return;
      if (s.connected && !s.isCorrectChain) w.classList.add('show');
      else w.classList.remove('show');
    }

    function renderStakeHint(s) {
      const quickBtn = document.querySelector('.mode-btn.pvp');
      if (!quickBtn) return;

      const hint = document.getElementById('tsQuickHint');
      if (!hint) return;

      const stake = (typeof window.QUICK_MATCH_STAKE !== 'undefined') ? window.QUICK_MATCH_STAKE : 0.001;
      const feeBps = s.houseFeeBps ?? 1000;
      const netPayout = stake * 2 * (1 - feeBps / 10000);

      if (!s.connected) {
        hint.textContent = `// CONNECT WALLET · ${fmtMoney(stake)} ENTRY → WIN ${fmtMoney(netPayout)}`;
        hint.className = 'ts-stake-hint';
      } else {
        const verdict = W.canAffordStake(stake);
        if (verdict.ok) {
          hint.textContent = `// READY · HAND: ${fmtMoney(s.handEth)} · WIN ${fmtMoney(netPayout)}`;
          hint.className = 'ts-stake-hint ok';
        } else {
          hint.textContent = '// ' + verdict.reason.toUpperCase();
          hint.className = 'ts-stake-hint warn';
        }
      }

      const sub = quickBtn.querySelector('.mode-btn-sub');
      if (sub) sub.textContent = `RANDOM OPPONENT · ${fmtMoney(stake)} STAKE`;
    }

    function openModal(id) { document.getElementById(id)?.classList.add('show'); }
    function closeModal(id) {
      const m = document.getElementById(id);
      if (m) m.classList.remove('show');
      if (id === 'tsModalWithdraw') stopCooldownTimer();
      m?.querySelectorAll('input').forEach(i => { i.value = ''; });
      m?.querySelectorAll('.ts-modal-error').forEach(e => { e.textContent = ''; });
      m?.querySelectorAll('.ts-modal-sub').forEach(e => {
        if (e.id.includes('UsdHint')) e.textContent = '≈ $0.00 USD';
      });
      m?.querySelectorAll('.ts-preset.active').forEach(p => p.classList.remove('active'));
    }

    function openDepositModal() {
      const s = W.getState();
      if (!s.connected) { W.connect(); return; }
      document.getElementById('tsDepWallet').textContent = window.formatCurrency(s.walletEth);
      document.getElementById('tsDepHand').textContent   = window.formatCurrency(s.handEth);
      updatePresetLabels();
      openModal('tsModalDeposit');
    }

    function updatePresetLabels() {
      const rate = window.ethUsdRate || 3000;
      document.querySelectorAll('#tsDepPresets .ts-preset').forEach(btn => {
        const amt = parseFloat(btn.dataset.amt);
        if (!amt) return;
        btn.textContent = window.currencyMode === 'USD'
          ? `${amt} ETH ($${(amt * rate).toFixed(0)})`
          : `${amt} ETH`;
      });
    }

    let cooldownInterval = null;
    function stopCooldownTimer() {
      if (cooldownInterval) { clearInterval(cooldownInterval); cooldownInterval = null; }
    }

    function setCooldownUI(secs) {
      const banner   = document.getElementById('tsWdrCooldown');
      const timer    = document.getElementById('tsWdrCooldownTimer');
      const wdrBtn   = document.getElementById('tsWdrGo');
      const allBtn   = document.getElementById('tsWdrAllGo');
      const amtInput = document.getElementById('tsWdrAmount');
      if (!banner) return;
      if (secs > 0) {
        banner.style.display = 'flex';
        timer.textContent    = fmtCooldown(secs);
        wdrBtn.disabled      = true;
        allBtn.disabled      = true;
        amtInput.disabled    = true;
      } else {
        banner.style.display = 'none';
        wdrBtn.disabled      = false;
        allBtn.disabled      = false;
        amtInput.disabled    = false;
      }
    }

    async function openWithdrawModal() {
      const s = W.getState();
      if (!s.connected) { W.connect(); return; }
      document.getElementById('tsWdrWallet').textContent = window.formatCurrency(s.walletEth);
      document.getElementById('tsWdrHand').textContent   = window.formatCurrency(s.handEth);
      openModal('tsModalWithdraw');

      stopCooldownTimer();
      let remaining = await W.getCooldownRemaining();
      setCooldownUI(remaining);

      if (remaining > 0) {
        cooldownInterval = setInterval(() => {
          remaining = Math.max(0, remaining - 1);
          setCooldownUI(remaining);
          if (remaining <= 0) stopCooldownTimer();
        }, 1000);
      }
    }

    function wireModalActions() {
      // Inputs are ALWAYS in ETH — hint always shows accurate USD equivalent.
      const updateUsdHint = (inputId, hintId) => {
        const ethVal = parseFloat(document.getElementById(inputId).value) || 0;
        const hint = document.getElementById(hintId);
        if (hint) {
          const rate = window.ethUsdRate || 3000;
          hint.textContent = `≈ $${(ethVal * rate).toFixed(2)} USD`;
        }
      };

      document.getElementById('tsDepAmount').addEventListener('input', () => updateUsdHint('tsDepAmount', 'tsDepUsdHint'));
      document.getElementById('tsWdrAmount').addEventListener('input', () => updateUsdHint('tsWdrAmount', 'tsWdrUsdHint'));

      document.querySelectorAll('#tsDepPresets .ts-preset').forEach(btn => {
        btn.onclick = () => {
          document.querySelectorAll('#tsDepPresets .ts-preset').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          document.getElementById('tsDepAmount').value = btn.dataset.amt;
          updateUsdHint('tsDepAmount', 'tsDepUsdHint');
        };
      });

      document.getElementById('tsDepGo').onclick = async () => {
        const amt = parseFloat(document.getElementById('tsDepAmount').value);
        const errEl = document.getElementById('tsDepError');
        if (!Number.isFinite(amt) || amt <= 0) { errEl.textContent = 'Enter a valid ETH amount'; return; }
        const s = W.getState();
        if (amt > s.walletEth) { errEl.textContent = `Wallet only has ${s.walletEth.toFixed(4)} ETH`; return; }
        errEl.textContent = '';
        const btn = document.getElementById('tsDepGo');
        btn.disabled = true;
        btn.textContent = 'CONFIRMING…';
        try {
          await W.deposit(amt);
          closeModal('tsModalDeposit');
        } catch (e) { errEl.textContent = friendlyError(e); }
        finally {
          btn.disabled = false;
          btn.textContent = 'CONFIRM DEPOSIT';
        }
      };

      document.getElementById('tsWdrGo').onclick = async () => {
        const amt = parseFloat(document.getElementById('tsWdrAmount').value);
        const errEl = document.getElementById('tsWdrError');
        if (!Number.isFinite(amt) || amt <= 0) { errEl.textContent = 'Enter a valid ETH amount'; return; }
        const s = W.getState();
        if (amt > s.handEth) { errEl.textContent = `Hand only has ${s.handEth.toFixed(4)} ETH`; return; }
        errEl.textContent = '';
        const btn = document.getElementById('tsWdrGo');
        btn.disabled = true;
        btn.textContent = 'CONFIRMING…';
        try {
          await W.withdraw(amt);
          closeModal('tsModalWithdraw');
        } catch (e) { errEl.textContent = friendlyError(e); }
        finally {
          btn.disabled = false;
          btn.textContent = 'WITHDRAW';
        }
      };

      document.getElementById('tsWdrAllGo').onclick = async () => {
        const errEl = document.getElementById('tsWdrError');
        const s = W.getState();
        if (s.handEth <= 0) { errEl.textContent = 'Hand is empty'; return; }
        errEl.textContent = '';
        const btn = document.getElementById('tsWdrAllGo');
        btn.disabled = true;
        btn.textContent = 'CONFIRMING…';
        try {
          await W.withdrawAll();
          closeModal('tsModalWithdraw');
        } catch (e) { errEl.textContent = friendlyError(e); }
        finally {
          btn.disabled = false;
          btn.textContent = 'WITHDRAW ALL';
        }
      };

      ['tsModalDeposit', 'tsModalWithdraw'].forEach(id => {
        const m = document.getElementById(id);
        m?.addEventListener('click', e => { if (e.target === m) closeModal(id); });
      });
    }

    let toastTimer = null;
    function showToast(msg, kind = '', hash = null) {
      const t = document.getElementById('tsTxToast');
      if (!t) return;
      t.textContent = '';
      const span = document.createElement('span');
      span.textContent = msg;
      t.appendChild(span);
      if (hash && /^0x[0-9a-fA-F]{64}$/.test(hash)) {
        const a = document.createElement('a');
        a.href = W.explorerTx(hash);
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = 'view ↗';
        t.appendChild(a);
      }
      t.className = 'ts-tx-toast show ' + kind;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => t.classList.remove('show'), 6000);
    }

    function friendlyError(err) {
      if (!err) return 'Unknown error';
      const msg = err.shortMessage || err.message || String(err);
      if (msg.includes('user rejected') || err.code === 4001 || err.code === 'ACTION_REJECTED') return 'Cancelled in wallet';
      if (msg.includes('insufficient funds')) return 'Not enough ETH for gas';
      if (msg.includes('cooldown active')) return 'Withdrawal cooldown is still active';
      if (msg.includes('paused')) return 'Contract is paused — try again later';
      return msg.slice(0, 90);
    }

    function attachLobbyConnectButtons() {
      window.connectWalletLobby = () => W.connect();
      window.connectWalletAuth  = () => W.connect();
    }

    W.onChange((event, s, data) => {
      renderWalletCard(s);
      renderNetworkWarn(s);
      renderStakeHint(s);

      window.walletAddress = s.address;
      window.walletBalance = s.handEth;

      const authStatus = document.getElementById('authWalletStatus');
      if (authStatus) {
        if (s.connected) {
          authStatus.textContent = '✓ WALLET LINKED: ' + s.addressShort;
          authStatus.classList.add('connected');
        } else {
          authStatus.textContent = 'NO WALLET LINKED — SKIP TO PLAY FREE';
          authStatus.classList.remove('connected');
        }
      }

      if (event === 'txSent') {
        showToast(`⏳ ${s.currency.toUpperCase()} TX SENT…`, '', data?.hash);
      } else if (event === 'txConfirmed') {
        if (data?.type === 'deposit')      showToast('✓ DEPOSIT CONFIRMED', 'success', data?.hash);
        else if (data?.type === 'withdraw' || data?.type === 'withdrawAll') showToast('✓ WITHDRAWAL CONFIRMED', 'success', data?.hash);
        else if (data?.type === 'settle')  showToast('✓ MATCH SETTLED ON-CHAIN', 'success', data?.hash);
        else if (data?.type === 'refund')  showToast('↺ MATCH REFUNDED ON-CHAIN', 'success', data?.hash);
        else if (data?.type === 'purchase') showToast('✓ MEDAL PURCHASE CONFIRMED', 'success', data?.hash);
      } else if (event === 'matchWon') {
        const amt = fmtMoney(data?.payout || 0);
        showToast(`🏆 MATCH WON · +${amt}`, 'success');
      } else if (event === 'matchLost') {
        const amt = fmtMoney(data?.stake || 0);
        showToast(`✗ MATCH LOST · -${amt}`, 'error');
      } else if (event === 'connected') {
        showToast(`✓ WALLET CONNECTED · ${s.addressShort}`, 'success');
      } else if (event === 'disconnected') {
        showToast('WALLET DISCONNECTED');
      }
    });

    buildWalletCard();
    buildModals();
    buildNetworkWarn();
    wireModalActions();
    attachLobbyConnectButtons();
    renderWalletCard(W.getState());
    renderStakeHint(W.getState());

    window.TapStarUI = {
      openDepositModal,
      openWithdrawModal,
      closeModal,
      showToast,
      canAffordStake: W.canAffordStake,
      refresh: () => {
        renderWalletCard(W.getState());
        renderStakeHint(W.getState());
        updatePresetLabels();

        const depModal = document.getElementById('tsModalDeposit');
        if (depModal && depModal.classList.contains('show')) {
          document.getElementById('tsDepWallet').textContent = window.formatCurrency(W.getState().walletEth);
          document.getElementById('tsDepHand').textContent   = window.formatCurrency(W.getState().handEth);
          document.getElementById('tsDepAmount').dispatchEvent(new Event('input'));
        }
        const wdrModal = document.getElementById('tsModalWithdraw');
        if (wdrModal && wdrModal.classList.contains('show')) {
          document.getElementById('tsWdrWallet').textContent = window.formatCurrency(W.getState().walletEth);
          document.getElementById('tsWdrHand').textContent   = window.formatCurrency(W.getState().handEth);
          document.getElementById('tsWdrAmount').dispatchEvent(new Event('input'));
        }
      }
    };
  });
})();
