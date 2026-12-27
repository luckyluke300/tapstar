// ═══════════════════════════════════════════════════════════════════════════
//   TAPSTAR · SETTLEMENT ORCHESTRATOR  (Phase 3 — Hardened)
// ───────────────────────────────────────────────────────────────────────────
//   Bridges the game's endGame() flow with the on-chain contract.
//
//   Flow:
//     1. endGame() writes finalReport to RTDB and calls TapStarSettle.handleMatchEnd()
//     2. Poll the signer Worker until it returns a {settle|refund} signature
//     3. If we are the winner (or designated refund submitter), call the contract
//     4. Update result-screen UI as we transition through states
//
//   States: writing → waiting_other → signing → submitting → confirmed | refunded | error
// ═══════════════════════════════════════════════════════════════════════════

(function () {
  'use strict';

  const WORKER_URL = 'https://tapstar-signer.gregmuco1.workers.dev';

  const POLL_INTERVAL_MS = 2500;
  const POLL_TIMEOUT_MS  = 6 * 60 * 1000;   // 6 min — slightly longer than worker's 5-min refund cutoff
  const REPORT_VERSION   = 1;

  // ─── INTERNAL STATE ───────────────────────────────────────────
  const state = {
    activeRoom: null,
    runId: 0,
    onUpdate: null
  };

  // ─── HELPERS ──────────────────────────────────────────────────
  function emit(runId, status, data = {}) {
    if (runId !== state.runId) return;
    if (state.onUpdate) {
      try { state.onUpdate(status, data); } catch (e) { console.warn('[settle ui]', e); }
    }
  }

  function buildFinalReport({ myScore, oppScore }) {
    return {
      version:  REPORT_VERSION,
      myScore:  Math.max(0, Math.floor(myScore)),
      oppScore: Math.max(0, Math.floor(oppScore)),
      reportedAt: window.firebase?.database?.ServerValue?.TIMESTAMP || Date.now()
    };
  }

  function cancel() {
    state.runId++;
    state.activeRoom = null;
    state.onUpdate = null;
  }

  // ─── MAIN ENTRY POINT ─────────────────────────────────────────
  async function handleMatchEnd(ctx) {
    const W = window.TapStarWallet;
    if (!W) { console.error('[settle] wallet module missing'); return null; }
    if (!ctx.roomCode) { console.error('[settle] no roomCode'); return null; }

    const runId = ++state.runId;
    state.activeRoom = ctx.roomCode;
    state.onUpdate   = ctx.onUpdate || null;

    const db = window.db || window.firebase?.database();
    if (!db) {
      emit(runId, 'error', { reason: 'firebase unavailable' });
      W.setActiveMatch?.(null);
      return null;
    }

    // ── 1. Write our finalReport to RTDB ────────────────────────
    emit(runId, 'writing');
    const myKey = `rooms/${ctx.roomCode}/p${ctx.myPlayerNum}/finalReport`;
    const report = buildFinalReport({ myScore: ctx.myScore, oppScore: ctx.oppScore });
    try {
      await db.ref(myKey).set(report);
      if (ctx.isHost) {
        await db.ref(`rooms/${ctx.roomCode}`).update({
          status: 'finished',
          finishedAt: window.firebase.database.ServerValue.TIMESTAMP
        });
      }
    } catch (e) {
      emit(runId, 'error', { reason: 'failed to write report: ' + (e.message || e) });
      W.setActiveMatch?.(null);
      return null;
    }

    // ── 2. Poll the worker until it returns a signature ─────────
    emit(runId, 'waiting_other');
    const result = await pollWorker(ctx.roomCode, runId);
    if (runId !== state.runId) return null;

    if (!result) {
      emit(runId, 'error', { reason: 'signing timed out' });
      W.setActiveMatch?.(null);
      return null;
    }

    if (result.error) {
      emit(runId, 'error', { reason: result.error });
      W.setActiveMatch?.(null);
      return null;
    }

    // ── 3. Submit to contract (only by the responsible client) ──
    const myAddr = (W.getAddress() || '').toLowerCase();

    try {
      if (result.kind === 'settle') {
        const isWinner = myAddr === result.winner.toLowerCase();
        if (isWinner) {
          return await submitSettle(result, ctx, runId);
        } else {
          emit(runId, 'opponent_settling', { winner: result.winner });
          return { outcome: 'loss', txHash: null };
        }
      }

      if (result.kind === 'refund') {
        const lower = [result.p1, result.p2].map(a => String(a).toLowerCase()).sort()[0];
        if (myAddr === lower) {
          return await submitRefund(result, ctx, runId);
        } else {
          emit(runId, 'opponent_refunding', { reason: result.reason });
          return { outcome: 'refund', txHash: null };
        }
      }

      emit(runId, 'error', { reason: 'worker returned unknown kind: ' + result.kind });
      return null;
    } finally {
      W.setActiveMatch?.(null);
    }
  }

  // ─── WORKER POLLING ───────────────────────────────────────────
  async function pollWorker(roomCode, runId) {
    const start = Date.now();

    while (Date.now() - start < POLL_TIMEOUT_MS) {
      if (runId !== state.runId) return null;
      try {
        const r = await fetch(WORKER_URL + '/sign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ roomCode })
        });
        const data = await r.json();

        if (data.status === 'pending') {
          emit(runId, 'waiting_other', { reason: data.reason });
          await sleep(POLL_INTERVAL_MS);
          continue;
        }

        return data;
      } catch (e) {
        console.warn('[settle] poll error', e);
        await sleep(POLL_INTERVAL_MS);
      }
    }
    return null;
  }

  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  // ─── SUBMIT SETTLEMENT TX ─────────────────────────────────────
  async function submitSettle(sig, ctx, runId) {
    const W = window.TapStarWallet;
    emit(runId, 'signing', { kind: 'settle' });

    try {
      const already = await W.isMatchSettled(sig.matchId);
      if (already) {
        emit(runId, 'confirmed', { txHash: null, outcome: 'win', payoutEth: estimateWinnerPayout(sig.stake) });
        return { outcome: 'win', txHash: null };
      }

      emit(runId, 'submitting', { kind: 'settle' });
      const receipt = await W.settleMatch({
        matchId:   sig.matchId,
        winner:    sig.winner,
        loser:     sig.loser,
        stake:     sig.stake,
        deadline:  sig.deadline,
        signature: sig.signature
      });
      const txHash = receipt?.hash || receipt?.transactionHash || null;
      emit(runId, 'confirmed', {
        txHash,
        outcome: 'win',
        payoutEth: estimateWinnerPayout(sig.stake)
      });
      return { outcome: 'win', txHash };
    } catch (e) {
      emit(runId, 'error', { reason: friendlyTxError(e) });
      return null;
    }
  }

  // ─── SUBMIT REFUND TX ─────────────────────────────────────────
  async function submitRefund(sig, ctx, runId) {
    const W = window.TapStarWallet;
    emit(runId, 'signing', { kind: 'refund' });

    try {
      const already = await W.isMatchSettled(sig.matchId);
      if (already) {
        emit(runId, 'refunded', { txHash: null, reason: sig.reason });
        return { outcome: 'refund', txHash: null };
      }

      emit(runId, 'submitting', { kind: 'refund' });
      const receipt = await W.refundMatch({
        matchId:   sig.matchId,
        p1:        sig.p1,
        p2:        sig.p2,
        stake:     sig.stake,
        deadline:  sig.deadline,
        signature: sig.signature
      });
      const txHash = receipt?.hash || receipt?.transactionHash || null;
      emit(runId, 'refunded', { txHash, reason: sig.reason });
      return { outcome: 'refund', txHash };
    } catch (e) {
      emit(runId, 'error', { reason: friendlyTxError(e) });
      return null;
    }
  }

  // ─── HELPERS ──────────────────────────────────────────────────
  function estimateWinnerPayout(stakeWei) {
    const stakeEth = parseFloat(stakeWei) / 1e18;
    const W = window.TapStarWallet?.getState();
    const feeBps = W?.houseFeeBps ?? 1000;
    return stakeEth * 2 * (1 - feeBps / 10000);
  }

  function friendlyTxError(e) {
    if (!e) return 'unknown error';
    const msg = e.shortMessage || e.message || String(e);
    if (msg.includes('user rejected') || e.code === 'ACTION_REJECTED' || e.code === 4001)
      return 'cancelled in wallet';
    if (msg.includes('insufficient funds')) return 'not enough ETH for gas';
    if (msg.includes('expired')) return 'signature expired — refresh and try again';
    if (msg.includes('already settled')) return 'match already settled';
    if (msg.includes('bad signature')) return 'invalid signature — please report this bug';
    return msg.slice(0, 100);
  }

  // ─── EXPORT ───────────────────────────────────────────────────
  window.TapStarSettle = {
    handleMatchEnd,
    cancel
  };
})();
