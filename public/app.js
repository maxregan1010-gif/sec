(() => {
  const STORAGE_KEY = 'cipherArenaDeviceKey';
  const $ = (selector, root = document) => root.querySelector(selector);
  const desktop = $('#desktop');
  const layer = $('#windowLayer');
  const registerOverlay = $('#registrationOverlay');
  const registerForm = $('#registerForm');
  const nameInput = $('#playerName');
  const registerError = $('#registerError');
  const toast = $('#toast');

  let deviceKey = localStorage.getItem(STORAGE_KEY) || '';
  let currentPlayer = null;
  let activeWindow = null;
  let toastTimer = null;
  let heartbeatTimer = null;

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (deviceKey) headers.authorization = `Bearer ${deviceKey}`;
    const response = await fetch(path, { ...options, headers, cache: 'no-store' });
    let data;
    try { data = await response.json(); } catch { data = {}; }
    if (!response.ok) {
      const error = new Error(data.error || `HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2800);
  }

  function setPlayer(player) {
    currentPlayer = player;
    $('#topTokens').textContent = Number(player.tokens ?? 0).toLocaleString('en-US');
    $('#taskbarName').textContent = player.name || 'بازیکن';
    $('#taskbarStatus').textContent = 'آنلاین';
    desktop.classList.remove('is-loading');
  }

  function showRegistration(message = '') {
    registerOverlay.hidden = false;
    registerError.textContent = message;
    setTimeout(() => nameInput.focus(), 80);
  }

  function makeDeviceKey() {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
  }

  async function bootstrap() {
    if (!deviceKey) {
      desktop.classList.remove('is-loading');
      showRegistration();
      return;
    }
    try {
      const data = await api('/api/me');
      setPlayer(data.player);
      startHeartbeat();
    } catch (error) {
      localStorage.removeItem(STORAGE_KEY);
      deviceKey = '';
      desktop.classList.remove('is-loading');
      showRegistration(error.status === 401 ? 'پروفایل این دستگاه پیدا نشد؛ یک نام تازه انتخاب کن.' : 'اتصال برقرار نشد. صفحه را دوباره بارگذاری کن.');
    }
  }

  registerForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = nameInput.value.trim();
    const button = $('button[type="submit"]', registerForm);
    if (name.length < 2 || name.length > 18) {
      registerError.textContent = 'نام باید بین ۲ تا ۱۸ کاراکتر باشد.';
      return;
    }
    button.disabled = true;
    registerError.textContent = '';
    const newKey = makeDeviceKey();
    try {
      const data = await api('/api/register', {
        method: 'POST',
        body: JSON.stringify({ name, key: newKey })
      });
      deviceKey = newKey;
      localStorage.setItem(STORAGE_KEY, deviceKey);
      registerOverlay.hidden = true;
      setPlayer(data.player);
      startHeartbeat();
      showToast('پروفایل ساخته شد. خوش آمدی!');
    } catch (error) {
      registerError.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  async function refreshMe() {
    try {
      const data = await api('/api/me');
      setPlayer(data.player);
      return data.player;
    } catch (error) {
      if (error.status === 401) {
        stopHeartbeat();
        localStorage.removeItem(STORAGE_KEY);
        deviceKey = '';
        showRegistration('نشست این دستگاه معتبر نیست. نامت را دوباره ثبت کن.');
      }
      throw error;
    }
  }

  function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = setInterval(async () => {
      try {
        await api('/api/heartbeat', { method: 'POST', body: '{}' });
        await refreshMe();
        if (activeWindow?.type === 'server') await loadPlayers(activeWindow.body);
      } catch { /* اتصال بعداً دوباره بررسی می‌شود. */ }
    }, 30000);
  }

  function stopHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  function updateClock() {
    const now = new Date();
    $('#clock').textContent = now.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  }
  updateClock();
  setInterval(updateClock, 15000);

  function closeWindow() {
    layer.replaceChildren();
    activeWindow = null;
    $('#taskbarStatus').textContent = 'آماده';
  }

  function createWindow({ title, icon, type, className = '', bodyHTML = '' }) {
    closeWindow();
    const win = document.createElement('section');
    win.className = `app-window ${className}`;
    win.innerHTML = `
      <header class="window-titlebar">
        <div class="window-title"><span class="window-title-icon">${icon}</span><span>${title}</span></div>
        <button class="window-close" type="button" aria-label="بستن پنجره">×</button>
      </header>
      <div class="window-body">${bodyHTML}</div>`;
    $('.window-close', win).addEventListener('click', closeWindow);
    layer.append(win);
    activeWindow = { type, element: win, body: $('.window-body', win) };
    $('#taskbarStatus').textContent = title;
    return activeWindow;
  }

  function addTerminalLine(content, style = '') {
    if (!activeWindow?.element) return;
    const output = $('#terminalContent', activeWindow.element);
    const line = document.createElement('div');
    line.className = `terminal-line ${style}`.trim();
    line.textContent = content;
    output.append(line);
    output.scrollTop = output.scrollHeight;
  }

  function openTerminal(mode = 'solo', target = null) {
    const title = mode === 'raid' ? `SERVER TERMINAL · ${target.name}` : 'COMMAND PROMPT';
    const prompt = mode === 'raid' ? 'C:\\CIPHER\\SERVER&gt;' : 'C:\\CIPHER&gt;';
    const win = createWindow({
      title,
      icon: '&gt;_',
      type: 'terminal',
      className: 'terminal-window',
      bodyHTML: `
        <div class="terminal-head"><span>SESSION / ${mode === 'raid' ? 'SHARED SERVER CODE' : 'SHARED CMD CODE'}</span><span class="terminal-state"><i class="online-dot"></i> READY</span></div>
        <div class="terminal-content" id="terminalContent"></div>
        <form class="terminal-form" id="terminalForm">
          <span class="terminal-prompt">${prompt}</span>
          <input class="terminal-input" id="terminalInput" maxlength="${mode === 'raid' ? 15 : 11}" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="type start" aria-label="دستور یا رمز">
          <button class="terminal-enter" type="submit">ENTER</button>
        </form>
        <div class="terminal-meta" id="terminalMeta">${mode === 'raid' ? 'SHARED CODE: 8-15 CHARACTERS  /  TARGET: ' + escapeHTML(target.name) + '  /  NO TIME LIMIT' : 'SHARED CODE: 7-11 CHARACTERS  /  NO TIME LIMIT'}</div>`
    });
    win.mode = mode;
    win.target = target;
    win.challenge = null;
    win.busy = false;
    addTerminalLine('');
    addTerminalLine('SHARED CODE: ALL PLAYERS USE THE SAME ACTIVE CODE.', 'dim');
    addTerminalLine('TYPE start TO BEGIN.', 'dim');

    const form = $('#terminalForm', win.element);
    const input = $('#terminalInput', win.element);
    input.focus();
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (win.busy) return;
      const value = input.value.trim();
      if (!value) return;
      input.value = '';
      if (!win.challenge) {
        addTerminalLine(`${prompt.replace('&gt;', '>')} ${value}`);
        if (value.toLowerCase() !== 'start') {
          addTerminalLine("COMMAND NOT FOUND", 'bad');
          return;
        }
        await startChallenge(win);
        return;
      }
      addTerminalLine(`${prompt.replace('&gt;', '>')} ${value}`);
      await submitGuess(win, value);
    });
  }

  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
  }

  async function startChallenge(win) {
    win.busy = true;
    const input = $('#terminalInput', win.element);
    input.disabled = true;
    try {
      const data = await api('/api/challenge/start', {
        method: 'POST',
        body: JSON.stringify({ mode: win.mode, targetId: win.target?.id })
      });
      win.challenge = data.challenge;
      const maxGuessLength = win.mode === 'raid' ? 15 : 11;
      input.maxLength = maxGuessLength;
      input.placeholder = `guess 1-${maxGuessLength} characters`;
      $('#terminalMeta', win.element).textContent = `SHARED CODE · LENGTH ${data.challenge.length}  /  NO TIME LIMIT`;
      addTerminalLine(`SHARED CHALLENGE ACTIVE · LENGTH ${data.challenge.length}`, 'info');
      addTerminalLine('ALL PLAYERS SHARE THIS CODE UNTIL ONE PLAYER SOLVES IT.', 'dim');
      addTerminalLine(`ENTER GUESS · 1 TO ${maxGuessLength} CHARACTERS.`, 'dim');
    } catch (error) {
      addTerminalLine(error.message, 'bad');
      input.placeholder = 'type start';
    } finally {
      win.busy = false;
      input.disabled = false;
      input.focus();
    }
  }

  async function submitGuess(win, guess) {
    const input = $('#terminalInput', win.element);
    if (!/^[A-Za-z0-9]+$/.test(guess)) {
      addTerminalLine('USE ENGLISH LETTERS AND NUMBERS ONLY.', 'bad');
      input.focus();
      return;
    }
    const maxGuessLength = win.mode === 'raid' ? 15 : 11;
    if (guess.length > maxGuessLength) {
      addTerminalLine(`LENGTH ERROR · MAXIMUM ${maxGuessLength}`, 'bad');
      input.focus();
      return;
    }
    win.busy = true;
    input.disabled = true;
    try {
      const data = await api('/api/challenge/guess', {
        method: 'POST',
        body: JSON.stringify({ challengeId: win.challenge.id, guess, ...(win.mode === 'raid' ? { targetId: win.target?.id } : {}) })
      });
      if (!data.solved) {
        addTerminalLine(`MATCH: ${data.matched}/${data.length}`, 'info');
        addTerminalLine(`MASK: ${data.mask}`, 'terminal-mask');
        addTerminalLine(`ATTEMPTS: ${data.attempts}`, 'dim');
      } else {
        addTerminalLine(data.message, 'good');
        if (data.earned > 0) addTerminalLine(`TOKENS: ${data.tokens} B`, 'info');
        else addTerminalLine('NO TRANSFER AVAILABLE', 'dim');
        win.challenge = null;
        input.maxLength = win.mode === 'raid' ? 15 : 11;
        input.placeholder = 'type start';
        $('#terminalMeta', win.element).textContent = 'SESSION COMPLETE  /  TYPE start FOR A NEW CHALLENGE';
        await refreshMe();
        if (win.mode === 'raid') showToast(`انتقال ${data.earned} توکن B انجام شد.`);
        else showToast(`۵ توکن B دریافت کردی.`);
      }
    } catch (error) {
      addTerminalLine(error.message, 'bad');
      if (error.status === 404 || error.status === 409) {
        win.challenge = null;
        input.maxLength = win.mode === 'raid' ? 15 : 11;
        input.placeholder = 'type start';
      }
    } finally {
      win.busy = false;
      input.disabled = false;
      input.focus();
    }
  }

  async function openLeaderboard() {
    const win = createWindow({
      title: 'LEADERBOARD', icon: '♜', type: 'leaderboard',
      bodyHTML: `
        <div class="panel-heading">
          <div><h2>جدول رتبه‌بندی</h2><p>بازیکنان بر اساس تعداد توکن B</p></div>
          <button class="refresh-button" id="refreshLeaderboard" type="button">↻ بروزرسانی</button>
        </div>
        <div id="leaderboardContent"><div class="empty-state">در حال دریافت اطلاعات...</div></div>`
    });
    $('#refreshLeaderboard', win.element).addEventListener('click', () => loadLeaderboard(win.body));
    await loadLeaderboard(win.body);
  }

  async function loadLeaderboard(body) {
    const holder = $('#leaderboardContent', body);
    holder.innerHTML = '<div class="empty-state">در حال دریافت اطلاعات...</div>';
    try {
      const data = await api('/api/leaderboard');
      if (!data.players.length) {
        holder.innerHTML = '<div class="empty-state">هنوز بازیکنی ثبت نشده است.</div>';
        return;
      }
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      const table = document.createElement('table');
      table.className = 'data-table';
      table.innerHTML = '<thead><tr><th>رتبه</th><th>نام بازیکن</th><th>توکن B</th></tr></thead>';
      const tbody = document.createElement('tbody');
      data.players.forEach((player, index) => {
        const tr = document.createElement('tr');
        const rank = document.createElement('td');
        rank.textContent = String(index + 1).padStart(2, '0');
        const name = document.createElement('td');
        name.textContent = player.name;
        const tokens = document.createElement('td');
        tokens.className = 'token-cell';
        tokens.textContent = `${Number(player.tokens).toLocaleString('en-US')} B`;
        tr.append(rank, name, tokens);
        tbody.append(tr);
      });
      table.append(tbody);
      wrap.append(table);
      holder.replaceChildren(wrap);
    } catch (error) {
      holder.innerHTML = `<div class="empty-state">${escapeHTML(error.message)}</div>`;
    }
  }

  async function openServer() {
    const win = createWindow({
      title: 'SERVER · ONLINE PLAYERS', icon: '▤', type: 'server',
      bodyHTML: `
        <div class="panel-heading">
          <div><h2>بازیکنان آنلاین</h2><p>برای شروع چالش، روی یک بازیکن بزن</p></div>
          <button class="refresh-button" id="refreshPlayers" type="button">↻ بروزرسانی</button>
        </div>
        <div class="player-list" id="playerList"><div class="empty-state">در حال جست‌وجوی بازیکنان...</div></div>
        <div class="panel-note">رمز بخش SERVER برای همه بازیکنان مشترک است و طول آن بین ۸ تا ۱۵ کاراکتر انتخاب می‌شود. با حل موفق، رمز مشترک برای همه تغییر می‌کند و تعدادی از توکن‌های بازیکن انتخاب‌شده به تو منتقل می‌شود.</div>`
    });
    $('#refreshPlayers', win.element).addEventListener('click', () => loadPlayers(win.body));
    await loadPlayers(win.body);
  }

  async function loadPlayers(body) {
    const holder = $('#playerList', body);
    if (!holder) return;
    try {
      const data = await api('/api/players');
      if (!data.players.length) {
        holder.innerHTML = '<div class="empty-state">فعلاً بازیکن دیگری آنلاین نیست.</div>';
        return;
      }
      const fragment = document.createDocumentFragment();
      data.players.forEach((player) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'player-card';
        const main = document.createElement('span');
        main.className = 'player-card-main';
        const avatar = document.createElement('span');
        avatar.className = 'player-avatar';
        avatar.textContent = (player.name || '?').slice(0, 1).toUpperCase();
        const info = document.createElement('span');
        const name = document.createElement('span');
        name.className = 'player-name';
        name.textContent = player.name;
        const status = document.createElement('span');
        status.className = 'player-status';
        status.innerHTML = '<i class="online-dot"></i> آنلاین';
        info.append(name, status);
        main.append(avatar, info);
        const balance = document.createElement('span');
        balance.className = 'player-balance';
        balance.textContent = `${Number(player.tokens).toLocaleString('en-US')} `;
        const unit = document.createElement('small');
        unit.textContent = 'B';
        balance.append(unit);
        button.append(main, balance);
        button.addEventListener('click', () => {
          if (Number(player.tokens) <= 1) {
            showToast('این بازیکن توکن قابل انتقال ندارد.');
            return;
          }
          openTerminal('raid', player);
        });
        fragment.append(button);
      });
      holder.replaceChildren(fragment);
    } catch (error) {
      holder.innerHTML = `<div class="empty-state">${escapeHTML(error.message)}</div>`;
    }
  }

  document.querySelectorAll('[data-open]').forEach((button) => {
    button.addEventListener('click', () => {
      const app = button.dataset.open;
      if (app === 'cmd') openTerminal('solo');
      if (app === 'leaderboard') openLeaderboard();
      if (app === 'server') openServer();
    });
  });

  bootstrap();
})();
