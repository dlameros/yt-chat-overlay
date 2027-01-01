(() => {
  const widgetBox = document.getElementById('widget-box');
  const container = document.getElementById('chat-container');
  const editFrame = document.getElementById('edit-frame');
  const hudControls = document.getElementById('hud-controls');
  const btnSettings = document.getElementById('btn-hud-settings');
  const btnDrag = document.getElementById('btn-hud-drag');
  const btnResize = document.getElementById('btn-hud-resize');

  const params = new URLSearchParams(window.location.search);
  const isObs = params.get('obs') === '1';
  const nativeCtrl = !isObs && window.overlayControls ? window.overlayControls : null;

  let settings = {
    lifetimeSec: 15,
    maxMessages: 7,
    fontSize: 16,
    bgOpacity: 72,
    showAvatars: true,
    showBadges: true,
    widgetRect: null
  };

  let ws = null;
  let reconnectTimer = null;
  let isEditMode = false;
  let isInteracting = false;

  function clampRect(rect) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.max(240, Math.min(vw, Math.round(rect.width || 420)));
    const height = Math.max(160, Math.min(vh, Math.round(rect.height || 500)));
    const left = Math.max(0, Math.min(vw - width, Math.round(rect.left ?? (vw - width - 24))));
    const top = Math.max(0, Math.min(vh - height, Math.round(rect.top ?? (vh - height - 24))));
    return { left, top, width, height };
  }

  function applyWidgetRect(rect) {
    if (isObs) return;
    if (!rect || typeof rect !== 'object') {
      widgetBox.style.left = '';
      widgetBox.style.top = '';
      widgetBox.style.right = '24px';
      widgetBox.style.bottom = '24px';
      widgetBox.style.width = '420px';
      widgetBox.style.height = '500px';
      return;
    }
    const c = clampRect(rect);
    widgetBox.style.right = 'auto';
    widgetBox.style.bottom = 'auto';
    widgetBox.style.left = `${c.left}px`;
    widgetBox.style.top = `${c.top}px`;
    widgetBox.style.width = `${c.width}px`;
    widgetBox.style.height = `${c.height}px`;
  }

  function getCurrentRect() {
    const r = widgetBox.getBoundingClientRect();
    return {
      left: Math.round(r.left),
      top: Math.round(r.top),
      width: Math.round(r.width),
      height: Math.round(r.height)
    };
  }

  if (isObs) {
    widgetBox.classList.add('obs-mode');
    container.style.paddingBottom = '12px';
  } else if (nativeCtrl) {
    hudControls.classList.remove('hidden');

    let dragging = false;
    let resizing = false;
    let startX = 0;
    let startY = 0;
    let startRect = null;

    const updateMousePass = (ignore) => {
      if (isEditMode || dragging || resizing) {
        nativeCtrl.setIgnoreMouse(false);
      } else {
        nativeCtrl.setIgnoreMouse(ignore);
      }
    };

    hudControls.addEventListener('mouseenter', () => updateMousePass(false));
    hudControls.addEventListener('mouseleave', () => updateMousePass(true));

    btnSettings.addEventListener('click', (e) => {
      e.stopPropagation();
      nativeCtrl.openSettings();
    });

    btnDrag.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      isInteracting = true;
      startX = e.clientX;
      startY = e.clientY;
      startRect = getCurrentRect();
      btnDrag.setPointerCapture(e.pointerId);
      nativeCtrl.setIgnoreMouse(false);
    });

    btnDrag.addEventListener('pointermove', (e) => {
      if (!dragging || !startRect) return;
      const next = clampRect({
        left: startRect.left + (e.clientX - startX),
        top: startRect.top + (e.clientY - startY),
        width: startRect.width,
        height: startRect.height
      });
      applyWidgetRect(next);
    });

    btnDrag.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      isInteracting = false;
      try { btnDrag.releasePointerCapture(e.pointerId); } catch {}
      const finalRect = getCurrentRect();
      settings.widgetRect = finalRect;
      nativeCtrl.saveWidgetRect(finalRect);
      updateMousePass(true);
    });

    btnResize.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      resizing = true;
      isInteracting = true;
      startX = e.clientX;
      startY = e.clientY;
      startRect = getCurrentRect();
      btnResize.setPointerCapture(e.pointerId);
      nativeCtrl.setIgnoreMouse(false);
    });

    btnResize.addEventListener('pointermove', (e) => {
      if (!resizing || !startRect) return;
      const next = clampRect({
        left: startRect.left,
        top: startRect.top,
        width: startRect.width + (e.clientX - startX),
        height: startRect.height + (e.clientY - startY)
      });
      applyWidgetRect(next);
    });

    btnResize.addEventListener('pointerup', (e) => {
      if (!resizing) return;
      resizing = false;
      isInteracting = false;
      try { btnResize.releasePointerCapture(e.pointerId); } catch {}
      const finalRect = getCurrentRect();
      settings.widgetRect = finalRect;
      nativeCtrl.saveWidgetRect(finalRect);
      updateMousePass(true);
    });
  } else {
    container.style.paddingBottom = '12px';
  }

  function applySettings(next) {
    settings = { ...settings, ...next };
    document.documentElement.style.setProperty('--font-size', `${settings.fontSize}px`);
    document.documentElement.style.setProperty(
      '--bg-opacity',
      String(Math.max(0, Math.min(95, Number(settings.bgOpacity) || 0)) / 100)
    );
    if (!isInteracting && !isObs && 'widgetRect' in next) {
      applyWidgetRect(next.widgetRect);
    }
    trimMessages();
  }

  function setEditMode(enabled) {
    if (isObs) return;
    isEditMode = Boolean(enabled);
    editFrame.classList.toggle('hidden', !isEditMode);
    hudControls.classList.toggle('edit-active', isEditMode);
    btnResize.classList.toggle('hidden', !isEditMode);
  }

  function trimMessages() {
    const max = Math.max(1, Number(settings.maxMessages) || 7);
    const items = Array.from(container.children).filter((el) => !el.classList.contains('leaving'));
    while (items.length > max) {
      const oldest = items.shift();
      removeMessageEl(oldest);
    }
  }

  function removeMessageEl(el) {
    if (!el || el.dataset.removing === '1') return;
    el.dataset.removing = '1';
    if (el._expireTimer) {
      clearTimeout(el._expireTimer);
      el._expireTimer = null;
    }
    el.classList.add('leaving');
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 450);
  }

  function clearChat() {
    const items = Array.from(container.children);
    for (const el of items) {
      if (el._expireTimer) clearTimeout(el._expireTimer);
    }
    container.innerHTML = '';
  }

  function buildAuthorColorClass(author) {
    if (author?.isOwner) return 'owner';
    if (author?.isModerator) return 'moderator';
    if (author?.isMember) return 'member';
    return '';
  }

  function appendBadges(parent, author) {
    if (!settings.showBadges || !author?.badges?.length) return;
    const wrap = document.createElement('span');
    wrap.className = 'msg-badges';
    for (const badge of author.badges) {
      if (badge.iconUrl) {
        const img = document.createElement('img');
        img.className = 'badge-img';
        img.src = badge.iconUrl;
        img.alt = badge.label || '';
        img.loading = 'eager';
        wrap.appendChild(img);
      } else if (badge.role === 'owner') {
        const span = document.createElement('span');
        span.className = 'badge-pill owner';
        span.title = badge.label || 'Владелец';
        span.textContent = '👑';
        wrap.appendChild(span);
      } else if (badge.role === 'moderator') {
        const span = document.createElement('span');
        span.className = 'badge-pill moderator';
        span.title = badge.label || 'Модератор';
        span.textContent = '🛡';
        wrap.appendChild(span);
      } else if (badge.role === 'verified') {
        const span = document.createElement('span');
        span.className = 'badge-pill verified';
        span.title = badge.label || 'Подтверждён';
        span.textContent = '✓';
        wrap.appendChild(span);
      }
    }
    if (wrap.childNodes.length > 0) {
      parent.appendChild(wrap);
    }
  }

  function appendParts(parent, parts) {
    if (!Array.isArray(parts)) return;
    for (const part of parts) {
      if (part.kind === 'emoji' && part.url) {
        const img = document.createElement('img');
        img.className = 'msg-emoji';
        img.src = part.url;
        img.alt = part.alt || '';
        img.loading = 'eager';
        img.decoding = 'async';
        img.onerror = () => {
          const fallback = document.createTextNode(part.alt || '');
          img.replaceWith(fallback);
        };
        parent.appendChild(img);
      } else if (part.text) {
        parent.appendChild(document.createTextNode(part.text));
      }
    }
  }

  function renderMessage(msg) {
    const card = document.createElement('div');
    const type = msg.type || 'text';
    card.className = `chat-msg ${type}`;

    const author = msg.author || { name: 'Зритель', badges: [] };
    const roleClass = buildAuthorColorClass(author);

    if (type === 'superchat' || type === 'sticker') {
      if (msg.bgColor) {
        card.style.background = msg.bgColor;
      }
      const head = document.createElement('div');
      head.className = 'superchat-head';
      if (settings.showAvatars && author.avatar) {
        const avatar = document.createElement('img');
        avatar.className = 'msg-avatar';
        avatar.src = author.avatar;
        avatar.alt = '';
        head.appendChild(avatar);
      }
      appendBadges(head, author);
      const nameEl = document.createElement('span');
      nameEl.className = `msg-author ${roleClass}`;
      nameEl.textContent = author.name;
      head.appendChild(nameEl);
      if (msg.amount) {
        const amountEl = document.createElement('span');
        amountEl.className = 'superchat-amount';
        amountEl.textContent = msg.amount;
        head.appendChild(amountEl);
      }
      card.appendChild(head);

      if (msg.parts?.length) {
        const textWrap = document.createElement('div');
        textWrap.className = 'msg-text';
        appendParts(textWrap, msg.parts);
        card.appendChild(textWrap);
      }

      if (msg.stickerUrl) {
        const sticker = document.createElement('img');
        sticker.className = 'msg-sticker';
        sticker.src = msg.stickerUrl;
        sticker.alt = 'Стикер';
        card.appendChild(sticker);
      }
    } else {
      if (settings.showAvatars && author.avatar) {
        const avatar = document.createElement('img');
        avatar.className = 'msg-avatar';
        avatar.src = author.avatar;
        avatar.alt = '';
        avatar.onerror = () => {
          avatar.style.display = 'none';
        };
        card.appendChild(avatar);
      }

      const body = document.createElement('div');
      body.className = 'msg-body';

      const authorRow = document.createElement('span');
      authorRow.className = 'msg-author-row';
      appendBadges(authorRow, author);

      const nameEl = document.createElement('span');
      nameEl.className = `msg-author ${roleClass}`;
      nameEl.textContent = author.name;
      authorRow.appendChild(nameEl);

      body.appendChild(authorRow);

      const textEl = document.createElement('span');
      textEl.className = 'msg-text';
      appendParts(textEl, msg.parts);
      body.appendChild(textEl);

      if (msg.subtext) {
        const sub = document.createElement('span');
        sub.className = 'msg-subtext';
        sub.textContent = msg.subtext;
        body.appendChild(sub);
      }

      card.appendChild(body);
    }

    container.appendChild(card);
    trimMessages();

    const lifetimeSec = Number(settings.lifetimeSec);
    if (lifetimeSec > 0) {
      card._expireTimer = setTimeout(() => {
        removeMessageEl(card);
      }, lifetimeSec * 1000);
    }
  }

  function connectWs() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}`;
    ws = new WebSocket(wsUrl);

    ws.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload.type === 'init') {
          if (payload.data?.settings) applySettings(payload.data.settings);
          setEditMode(Boolean(payload.data?.editMode));
        } else if (payload.type === 'settings') {
          applySettings(payload.data || {});
        } else if (payload.type === 'editMode') {
          setEditMode(Boolean(payload.enabled));
        } else if (payload.type === 'message') {
          renderMessage(payload.data);
        } else if (payload.type === 'clear') {
          clearChat();
        }
      } catch {
        // Ignore malformed packets
      }
    };

    ws.onclose = () => {
      reconnectTimer = setTimeout(connectWs, 1500);
    };

    ws.onerror = () => {
      try { ws.close(); } catch {}
    };
  }

  connectWs();
})();
