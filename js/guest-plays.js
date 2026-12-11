(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.IronarabeGuests = api;
})(typeof globalThis === 'object' ? globalThis : this, function (root) {
  'use strict';

  const GUEST_PENDING_PREFIX = 'ironarabe.guestPlay.v1.';
  const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const VERSION_PATTERN = /^ironarabe-web-1\.4\.1-stagepack001-v2-(sunset|aurora|ocean|leaf|amber|wisteria|coral|nebula|breeze|autumn)-r[0-3]$/;

  function attempt(operation) {
    try { return operation(); }
    catch (_) { return undefined; }
  }

  function validUUID(value) {
    return typeof value === 'string' && UUID_PATTERN.test(value);
  }

  function normalizeVersion(value) {
    if (typeof value !== 'string') return null;
    const version = value.trim();
    return version.length <= 80 && VERSION_PATTERN.test(version) ? version : null;
  }

  function cryptographicUUID() {
    const crypto = attempt(() => root.crypto);
    const native = attempt(() => crypto.randomUUID());
    if (validUUID(native)) return native;
    return attempt(() => {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    });
  }

  function validAcknowledgement(response, row) {
    return response !== null && typeof response === 'object' && !Array.isArray(response)
      && response.accepted === true && response.start_id === row.startId
      && response.game_slug === 'ironarabe' && validUUID(response.play_id)
      && response.client_version === row.clientVersion;
  }

  const permanentReasons = new Set(['required_input_missing', 'invalid_input', 'start_id_conflict']);

  const backupName = 'ironarabe-guest-start-backup-v1';

  // Scope fallback to anonymous starts. The common receipt and ranking have their own stores.
  async function backupAccess(mode, action, create = false, strict = false) {
    let db;
    try {
      const idb = root.indexedDB;
      if (!idb) {
        if (strict && 'indexedDB' in root) throw Error('Guest backup unreadable');
        return;
      }
      if (!create && typeof idb.databases === 'function') {
        let databases;
        try { databases=await idb.databases(); } catch { /* Probe the exact name instead. */ }
        if (databases && !databases.some(entry => entry.name === backupName)) return;
      }
      db = await new Promise((resolve, reject) => {
        const request = idb.open(backupName, 1);
        let blocked = false, absent = false;
        request.onblocked = () => { blocked = true; reject(new Error('Guest backup database is blocked')); };
        request.onupgradeneeded = event => {
          if (!create) { absent=event.oldVersion===0;request.transaction.abort(); }
          else request.result.createObjectStore('pending', {keyPath:'startId'});
        };
        request.onerror = () => absent ? resolve(null) : reject(request.error);
        request.onsuccess = () => { if (blocked) request.result.close(); else resolve(request.result); };
      });
      if (!db) return;
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction('pending', mode);
        const request = action(transaction.objectStore('pending'));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = transaction.onerror = () => reject(transaction.error);
      });
    } catch (error) {
      if (strict) throw error;
      // If both stores are unavailable the in-memory copy remains retryable in this tab.
    } finally { db?.close(); }
  }

  function createGuestPlayCounter({ storage, send, randomUUID, onChange, host, now = () => Date.now() } = {}) {
    if (storage === undefined) storage = attempt(() => root.localStorage);
    if (randomUUID === undefined) randomUUID = cryptographicUUID;
    const pending = [];
    const seen = new Set();
    let inFlight = null;
    let followUpRequested = false;
    let writes = Promise.resolve();
    const retryKey='ironarabe.guestPlay.retry.v1', minDelay=15000, maxDelay=300000, maxServerDelay=86400000;
    let cooldown, timer, timerAt=0, backupRetryAt=0, scanFails=0, disposed=false;
    function checkedCooldown(row) {
      const time=now();
      return row && Number.isSafeInteger(row.until) && Math.abs(row.until-time)<=maxServerDelay &&
        Number.isSafeInteger(row.delay) && row.delay>=minDelay && row.delay<=maxDelay ? row : undefined;
    }
    function readCooldown() {
      return checkedCooldown(attempt(()=>JSON.parse(storage.getItem(retryKey))));
    }
    function currentCooldown() {
      const stored=readCooldown();
      if(stored && (!cooldown || stored.until>=cooldown.until))cooldown=stored;
      return cooldown;
    }
    function cancelTimer() {
      if(timer!==undefined)host?.clearTimeout?.(timer);
      timer=undefined; timerAt=0;
    }
    function scheduleRetry(until) {
      if(!host || disposed || host.navigator?.onLine===false || timerAt===until)return;
      cancelTimer();
      timerAt=until;
      timer=host.setTimeout(()=>{
        timer=undefined; timerAt=0; void retry();
      },Math.max(1,until-now()));
    }
    async function postpone(error) {
      const previous=currentCooldown();
      const recommended=Number.isFinite(error?.retryAfterMs)?Math.ceil(error.retryAfterMs):0;
      const delay=Math.min(maxDelay,previous?previous.delay*2:minDelay);
      // The local backoff cap is not permission to retry early against the server.
      const wait=Math.max(delay,Math.min(maxServerDelay,recommended));
      cooldown={until:Math.max(previous?.until??0,now()+wait),delay};
      attempt(()=>storage.setItem(retryKey,JSON.stringify(cooldown)));
      scheduleRetry(cooldown.until);
      const saved=cooldown;
      // Keep the greatest confirmed hold when two tabs see different HTTP waits.
      await backupAccess('readwrite',store=>{
        const previous=store.get(retryKey);
        previous.onsuccess=()=>{
          const prior=checkedCooldown(previous.result?.cooldown);
          if(!prior||prior.until<saved.until)store.put({startId:retryKey,cooldown:saved});
        };
        return previous;
      },true);
    }
    function clearAcknowledgedDelay(observed) {
      if(!host||!observed)return;
      const stored=readCooldown();
      if(stored?.until===observed.until && stored.delay===observed.delay)
        attempt(()=>storage.removeItem(retryKey));
      if(cooldown===observed || cooldown?.until===observed.until)cooldown=undefined;
    }

    function persist(row, terminal = false) {
      const key = GUEST_PENDING_PREFIX + row.startId;
      const json = JSON.stringify(row);
      const local = attempt(() => { storage.setItem(key, json); return storage.getItem(key) === json; });
      if (!local || terminal) writes = writes.then(() => backupAccess('readwrite', store => store.put(row), !local));
    }

    async function recoverBackup() {
      const recovered = await backupAccess('readonly', store => store.getAll(), false, true) ?? [];
      for (const row of recovered) {
        if (row?.startId===retryKey) {
          const saved=checkedCooldown(row.cooldown);
          if(saved&&(!cooldown||saved.until>cooldown.until))cooldown=saved;
          continue;
        }
        if (!validUUID(row?.startId) || normalizeVersion(row.clientVersion) !== row.clientVersion) continue;
        const id = row.startId.toLowerCase();
        const terminal = Object.keys(row).length === 3 && permanentReasons.has(row.permanentFailure);
        if (!terminal && Object.keys(row).length !== 2) continue;
        const pos = pending.findIndex(item => item.startId.toLowerCase() === id);
        if (pos >= 0 && (terminal || pending[pos].clientVersion !== row.clientVersion)) pending.splice(pos, 1);
        if (seen.has(id)) continue;
        seen.add(id);
        if (!terminal) pending.push(row);
      }
    }

    function mergeStored() {
      const keys = attempt(() => {
        const length = storage.length;
        if (!Number.isSafeInteger(length) || length < 0) return [];
        return Array.from({ length }, (_, index) => storage.key(index));
      }) || [];
      let added = false;
      for (const key of keys) {
        if (typeof key !== 'string' || !key.startsWith(GUEST_PENDING_PREFIX)) continue;
        const startId = key.slice(GUEST_PENDING_PREFIX.length);
        if (!validUUID(startId) || seen.has(startId.toLowerCase())) continue;
        const saved = attempt(() => JSON.parse(storage.getItem(key)));
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)
          || saved.startId !== startId) continue;
        const clientVersion = normalizeVersion(saved.clientVersion);
        if (clientVersion === null) continue;
        const terminal = Object.keys(saved).length === 3 && permanentReasons.has(saved.permanentFailure);
        if (!terminal && Object.keys(saved).length !== 2) continue;
        seen.add(startId.toLowerCase());
        if (terminal) continue;
        pending.push({ startId, clientVersion });
        added = true;
      }
      return added;
    }

    function notify(row, status) {
      if (row.status === status) return;
      row.status = status;
      attempt(() => { if (onChange) onChange(row.startId, status); });
    }

    function retry({ recover = false } = {}) {
      if(disposed || host?.navigator?.onLine===false)return Promise.resolve();
      const merged = mergeStored();
      if (inFlight) {
        if (merged || recover) followUpRequested = true;
        return inFlight;
      }
      followUpRequested = false;
      inFlight = Promise.resolve().then(async () => {
        let followedUp = false;
        try {
          await writes;
          if (now()<backupRetryAt) { scheduleRetry(backupRetryAt); return; }
          try { await recoverBackup(); }
          catch {
            const delays=[15_000,30_000,60_000];
            backupRetryAt=now()+delays[scanFails];
            scanFails=Math.min(scanFails+1,delays.length-1);
            scheduleRetry(backupRetryAt);
            return;
          }
          backupRetryAt=0;scanFails=0;
          while (pending.length) {
            if(disposed || host?.navigator?.onLine===false)return;
            const observed=host?currentCooldown():undefined;
            if(observed?.until>now()){scheduleRetry(observed.until);return;}
            cancelTimer();
            const row = pending[0];
            notify(row, 'pending');
            try {
              const response = await send({ p_start_id: row.startId, p_game_slug: 'ironarabe', p_client_version: row.clientVersion });
              if (response?.accepted === false && permanentReasons.has(response.reason)) {
                pending.shift();
                persist({startId: row.startId, clientVersion: row.clientVersion, permanentFailure: response.reason}, true);
                await writes;
                notify(row, 'failed');
                clearAcknowledgedDelay(observed);
                continue;
              }
              if (!validAcknowledgement(response, row)) throw new Error('Invalid guest start acknowledgement');
            } catch (error) {
              notify(row, 'failed');
              if(host){await postpone(error);for(const waiting of pending)notify(waiting,'failed');return;}
              // A newly queued game can request one follow-up, never an offline loop.
              if (!followedUp && followUpRequested) {
                followedUp = true;
                followUpRequested = false;
                continue;
              }
              // Every queued game is waiting on this failed drain, including the
              // current replay whose own RPC has not started yet.
              for (const waiting of pending) notify(waiting, 'failed');
              return;
            }
            clearAcknowledgedDelay(observed);
            pending.shift();
            attempt(() => storage.removeItem(GUEST_PENDING_PREFIX + row.startId));
            await backupAccess('readwrite', store => store.delete(row.startId));
            notify(row, 'success');
          }
        } finally {
          inFlight = null;
          followUpRequested = false;
        }
      });
      return inFlight;
    }

    function record(clientVersion) {
      if(disposed)return null;
      clientVersion = normalizeVersion(clientVersion);
      if (clientVersion === null) return null;
      mergeStored();
      const generated = attempt(() => randomUUID());
      if (!validUUID(generated)) return null;
      const startId = generated.toLowerCase();
      if (seen.has(startId)) return null;
      const row = { startId, clientVersion };
      pending.push(row);
      seen.add(startId);
      persist({startId, clientVersion});
      if (inFlight) followUpRequested = true;
      notify(row, 'pending');
      void retry();
      return row.startId;
    }

    return { record, retry, dispose(){disposed=true;cancelTimer();} };
  }

  return { createGuestPlayCounter, GUEST_PENDING_PREFIX };
});
