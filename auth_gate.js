/**
 * PANTALLA DE ACCESO CON PIN / CONTRASEÑA
 *
 * Bloquea el mapa hasta que se introduce el PIN. El PIN no se guarda en claro:
 * auth_config.js solo contiene una huella PBKDF2-SHA256 (sal + hash).
 * Se genera con:  node set_pin.js
 *
 * AVISO: es una protección del lado del navegador. Frena a quien reciba el
 * enlace, pero alguien con conocimientos técnicos puede saltársela, porque
 * la web y sus datos son públicos (GitHub Pages).
 */
(function () {
  const SESSION_KEY = 'cd_map_session_v1';
  const LOCK_KEY = 'cd_map_lock_v1';
  const MAX_ATTEMPTS = 5;
  const LOCK_SECONDS = 60;

  function hexToBytes(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  function bytesToHex(buf) {
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function derive(pin, cfg) {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: hexToBytes(cfg.salt), iterations: cfg.iterations },
      key,
      256
    );
    return bytesToHex(bits);
  }

  function getConfig() {
    const cfg = window.MAP_AUTH;
    if (!cfg || !cfg.salt || !cfg.hash || !cfg.iterations) return null;
    return cfg;
  }

  function hasValidSession(cfg) {
    try {
      const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      // Si se cambia el PIN, la huella cambia y las sesiones antiguas dejan de valer
      return !!(s && s.exp > Date.now() && s.tag === cfg.hash.slice(0, 16));
    } catch (e) {
      return false;
    }
  }

  function saveSession(cfg) {
    const hours = cfg.sessionHours || 12;
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      exp: Date.now() + hours * 3600 * 1000,
      tag: cfg.hash.slice(0, 16)
    }));
  }

  function getLock() {
    try {
      return JSON.parse(localStorage.getItem(LOCK_KEY) || 'null') || { fails: 0, until: 0 };
    } catch (e) {
      return { fails: 0, until: 0 };
    }
  }

  function setLock(lock) {
    localStorage.setItem(LOCK_KEY, JSON.stringify(lock));
  }

  function buildScreen() {
    const wrap = document.createElement('div');
    wrap.id = 'auth-gate';
    wrap.className = 'auth-gate';
    wrap.innerHTML = `
      <form class="auth-card glass" id="auth-form" autocomplete="off">
        <div class="auth-logo">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
            <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
          </svg>
        </div>
        <h1 class="auth-title">Control Delivery</h1>
        <p class="auth-sub">Introduce el PIN para ver el mapa</p>
        <input type="password" id="auth-pin" class="auth-input" placeholder="PIN o contraseña" autocomplete="current-password" autofocus>
        <div id="auth-error" class="auth-error" role="alert"></div>
        <button type="submit" id="auth-submit" class="auth-btn">Entrar</button>
        <p class="auth-foot">El acceso se recuerda en este equipo durante unas horas.</p>
      </form>
    `;
    document.body.appendChild(wrap);
    return wrap;
  }

  function showNotConfigured() {
    const wrap = buildScreen();
    wrap.querySelector('.auth-sub').textContent = 'El acceso al mapa todavía no está configurado.';
    wrap.querySelector('#auth-pin').remove();
    wrap.querySelector('#auth-submit').remove();
    wrap.querySelector('.auth-foot').textContent = 'Ejecuta "node set_pin.js" en la carpeta del proyecto para crear el PIN.';
  }

  window.logoutMap = function () {
    localStorage.removeItem(SESSION_KEY);
    window.location.reload();
  };

  window.requireMapPin = function (onUnlock) {
    const cfg = getConfig();
    if (!cfg) {
      showNotConfigured();
      return;
    }
    if (!window.crypto || !crypto.subtle) {
      const wrap = buildScreen();
      wrap.querySelector('.auth-sub').textContent = 'Este navegador no permite comprobar el PIN. Abre el mapa desde la dirección https.';
      return;
    }
    if (hasValidSession(cfg)) {
      onUnlock();
      return;
    }

    const wrap = buildScreen();
    const form = wrap.querySelector('#auth-form');
    const input = wrap.querySelector('#auth-pin');
    const errorEl = wrap.querySelector('#auth-error');
    const btn = wrap.querySelector('#auth-submit');
    let lockTimer = null;

    function refreshLockUi() {
      const lock = getLock();
      const left = Math.ceil((lock.until - Date.now()) / 1000);
      if (left > 0) {
        input.disabled = true;
        btn.disabled = true;
        errorEl.textContent = `Demasiados intentos. Espera ${left} s.`;
        clearTimeout(lockTimer);
        lockTimer = setTimeout(refreshLockUi, 1000);
        return true;
      }
      input.disabled = false;
      btn.disabled = false;
      if (lock.until) {
        errorEl.textContent = '';
        setLock({ fails: 0, until: 0 });
        input.focus();
      }
      return false;
    }

    refreshLockUi();
    setTimeout(() => input.focus(), 50);

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (refreshLockUi()) return;
      const pin = input.value.trim();
      if (!pin) {
        errorEl.textContent = 'Escribe el PIN.';
        return;
      }

      btn.disabled = true;
      btn.textContent = 'Comprobando...';
      let ok = false;
      try {
        ok = (await derive(pin, cfg)) === cfg.hash;
      } catch (err) {
        console.error('Error comprobando el PIN:', err);
      }
      btn.textContent = 'Entrar';
      btn.disabled = false;

      if (ok) {
        setLock({ fails: 0, until: 0 });
        saveSession(cfg);
        wrap.remove();
        onUnlock();
        return;
      }

      const lock = getLock();
      lock.fails += 1;
      if (lock.fails >= MAX_ATTEMPTS) {
        lock.until = Date.now() + LOCK_SECONDS * 1000;
        lock.fails = 0;
      }
      setLock(lock);
      input.value = '';
      input.classList.remove('shake');
      void input.offsetWidth;
      input.classList.add('shake');
      if (!refreshLockUi()) {
        errorEl.textContent = `PIN incorrecto. Te quedan ${MAX_ATTEMPTS - lock.fails} intentos.`;
        input.focus();
      }
    });
  };
})();
