/**
 * MYCHAL SMP Launcher (SMPClient) — Server Tracker, Live Pinging & Warden Safety Probe
 */

    // ── Server Tracker & Pinning Rendering ──────────────────────────────────
    function computeQuickPlayScore(s, nowMs) {
        const playCount = Math.max(0, Number(s.playCount) || 0);
        const playHours = Math.max(0, Number(s.playtimeSeconds) || 0) / 3600;
        const lastJoined = Number(s.lastJoined) || 0;
        const addedAt = Number(s.addedAt) || 0;

        // Smooth log-scaled frequency so one old favorite doesn't bury a server you play all week
        const freqScore = Math.log1p(playCount) * 30 + Math.log1p(playHours * 4) * 18;

        // Exponential recency boost (3-day halflife)
        let recencyScore = 0;
        if (lastJoined > 0) {
            const ageDays = Math.max(0, (nowMs - lastJoined) / 86_400_000);
            recencyScore = 48 * Math.pow(0.5, ageDays / 3);
        }

        // Freshly-added boost (decays over ~48h with 18h halflife) so newly added servers surface immediately
        let newlyAddedScore = 0;
        if (addedAt > 0) {
            const addedHours = Math.max(0, (nowMs - addedAt) / 3_600_000);
            if (addedHours <= 48) {
                newlyAddedScore = 62 * Math.pow(0.5, addedHours / 18);
            }
        }

        // Tiny tie-breaker keeping official network ahead on equal scores
        const officialBonus = isMainMychalServer(s) ? 0.5 : 0;
        return freqScore + recencyScore + newlyAddedScore + officialBonus;
    }

    function isOfficialPvpServer(s) {
        const lowerIp = String(s?.ip || '').toLowerCase().trim();
        const lowerId = String(s?.id || '').toLowerCase().trim();
        return lowerId === 'duelsmp' || lowerIp === 'pvp.mychalsmp.net' || lowerIp === 'pvp.mychalsmp.xyz';
    }

    function resolveServerDisplayName(s) {
        if (!s) return 'Server';
        if (isMainMychalServer(s)) return 'MYCHAL SMP';
        const raw = String(s.name || '').trim();
        const isGeneric = !raw || raw.toLowerCase() === 'minecraft server';
        if (isOfficialPvpServer(s) && (isGeneric || raw.toUpperCase() === 'MYCHAL PVP')) {
            return 'MYCHAL PvP';
        }
        if (!isGeneric) return raw;
        const cleanHost = String(s.ip || '').trim().split(':')[0].replace(/^(?:play|mc)\./i, '');
        if (!cleanHost) return 'Server';
        return cleanHost.charAt(0).toUpperCase() + cleanHost.slice(1);
    }

    function getSortedServers() {
        const servers = currentConfig.servers || [];
        const nowMs = Date.now();
        return [...servers].sort((a, b) => {
            const mainA = isMainMychalServer(a);
            const mainB = isMainMychalServer(b);
            if (mainA !== mainB) return mainA ? -1 : 1;

            const pvpA = isOfficialPvpServer(a);
            const pvpB = isOfficialPvpServer(b);
            if (pvpA !== pvpB) return pvpA ? -1 : 1;

            // Pinned servery mají vždy přednost
            if (a.pinned && !b.pinned) return -1;
            if (!a.pinned && b.pinned) return 1;

            const scoreDiff = computeQuickPlayScore(b, nowMs) - computeQuickPlayScore(a, nowMs);
            if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;

            // Stabilní fallback: nejnověji přidaný / připojený
            const recentA = Math.max(Number(a.lastJoined) || 0, Number(a.addedAt) || 0);
            const recentB = Math.max(Number(b.lastJoined) || 0, Number(b.addedAt) || 0);
            if (recentB !== recentA) return recentB - recentA;

            return 0;
        });
    }

    async function recordServerJoin(serverIpOrHost) {
        if (!serverIpOrHost) return;
        const cleanTarget = serverIpOrHost.toLowerCase().trim();
        const servers = currentConfig.servers || [];
        let matched = false;

        for (const s of servers) {
            const ip = (s.ip || '').toLowerCase();
            const sub = (s.subdomain || '').toLowerCase();
            const backup = (s.backupIp || '').toLowerCase();
            const isMychal = (cleanTarget.includes('mychalsmp') || cleanTarget === '130.61.89.37') && (s.id === 'mychalsmp' || s.ip === 'mychalsmp.net' || s.ip === 'mychalsmp.xyz');

            if (ip === cleanTarget || sub === cleanTarget || backup === cleanTarget || isMychal) {
                s.playCount = (Number(s.playCount) || 0) + 1;
                s.lastJoined = Date.now();
                matched = true;
                break;
            }
        }

        if (matched) {
            try {
                await window.api.saveConfig({ servers });
                renderServerTracker();
                renderServersFullTab();
            } catch (e) {
                console.warn('[SERVER TRACKER] Nelze uložit statistiku serveru:', e);
            }
        }
    }

    async function handleQuickJoinServer(srv) {
        if (isRunning) {
            showToast('Hra již běží. Před připojením k serveru nejprve ukonči běžící instanci.', 'error');
            return;
        }
        if (isLaunching) {
            showToast('Probíhá spouštění nebo stahování verze. Počkej na dokončení.', 'warning');
            return;
        }
        const targetProfileId = resolveLaunchProfileId();
        const targetProf = targetProfileId ? (currentConfig.profiles || []).find(p => p.id === targetProfileId) : null;
        if (!targetProfileId || !targetProf) {
            showToast('Nejprve vytvoř nebo importuj profil.', 'info');
            openCreateProfileModal();
            return;
        }
        if (isComingSoonProfile(targetProf)) {
            showToast('Minecraft 26.4 zatím není vydaný. Vyber jiný profil.', 'info');
            return;
        }
        if (!isUserAuthenticated()) {
            showToast('Nejprve se přihlas přes Microsoft nebo aktivuj offline testování.', 'info');
            switchTab('play');
            return;
        }
        selectActiveProfile(targetProfileId);

        const cleanSrv = String(srv || '').toLowerCase().trim();
        if (cleanSrv.includes('mychalsmp')) {
            try {
                const scan = await window.api.checkWardenProbe(targetProfileId);
                if (scan && !scan.clean) {
                    currentIllegalMods = scan.illegalMods || [];
                    showToast('Quick Play zablokován: V profilu jsou nepovolené módy pro MYCHAL SMP.', 'error');
                    openWardenModal();
                    return;
                }
            } catch (e) {
                console.warn('[MOD CHECK] Warden check selhal při quick-joinu:', e);
            }
        }

        recordServerJoin(srv);
        startLaunch(targetProfileId, srv);
    }

    function isMainMychalServer(s) {
        const lowerIp = String(s?.ip || '').toLowerCase().trim();
        return s?.id === 'mychalsmp' || lowerIp === 'mychalsmp.net' || lowerIp === 'mychalsmp.xyz';
    }

    function isMychalNetworkServer(s) {
        if (isMainMychalServer(s)) return true;
        const lowerIp = String(s?.ip || '').toLowerCase().trim();
        const lowerId = String(s?.id || '').toLowerCase().trim();
        return lowerId === 'duelsmp' || lowerId.includes('mychalsmp') || lowerIp.includes('mychalsmp') || lowerIp === '130.61.89.37';
    }

    const PLAY_ICON_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5.6a1.4 1.4 0 0 1 2.13-1.19l10.2 6.4a1.4 1.4 0 0 1 0 2.38l-10.2 6.4A1.4 1.4 0 0 1 6 18.4V5.6z"></path></svg>';
    // Pure vector split-triangle + diagonal slash (zero duplicate <mask> IDs, crisp at 15px)
    const PLAY_BLOCKED_ICON_SVG = '<svg class="play-blocked-svg" viewBox="0 0 24 24" aria-hidden="true">'
        + '<path class="play-blocked-tri" d="M7.5 6.4V4.8a1.5 1.5 0 0 1 2.27-1.29l6.3 3.78-8.57 8.57V6.4z" opacity="0.42"></path>'
        + '<path class="play-blocked-tri" d="M18.6 9.6l2.37 1.42a1.5 1.5 0 0 1 0 2.58l-11.2 6.72A1.5 1.5 0 0 1 7.5 19.03v-.42L18.6 9.6z" opacity="0.42"></path>'
        + '<line class="play-blocked-slash" x1="4.5" y1="19.5" x2="19.5" y2="4.5"></line>'
        + '</svg>';

    function isQuickJoinBlockedForServer(s) {
        return currentIllegalMods.length > 0 && isMychalNetworkServer(s);
    }

    function applyWardenBlockedStateToCard(itemEl, serverObj) {
        if (!itemEl) return;
        const blocked = isQuickJoinBlockedForServer(serverObj);
        const btn = itemEl.querySelector('.btn-quick-join');
        if (btn) {
            btn.classList.toggle('is-warden-blocked', blocked);
            btn.innerHTML = blocked ? PLAY_BLOCKED_ICON_SVG : PLAY_ICON_SVG;
            const label = blocked
                ? `Zablokováno · ${currentIllegalMods.length} nepovolených módů`
                : 'Připojit se';
            btn.title = label;
            btn.setAttribute('aria-label', label);
        }
        const morphBtn = itemEl.querySelector('.btn-morph-join');
        if (morphBtn) {
            morphBtn.classList.toggle('is-warden-blocked', blocked);
            morphBtn.innerHTML = blocked
                ? `<span>${PLAY_BLOCKED_ICON_SVG}VYŘEŠIT MÓDY (${currentIllegalMods.length})</span>`
                : '<span><svg class="ui-icon-svg ui-icon-svg--sm btn-quickplay-icon" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>PŘIPOJIT SE</span>';
        }
    }

    function syncWardenBlockedCardButtons() {
        if (!trackedServersList) return;
        const servers = getSortedServers();
        trackedServersList.querySelectorAll('.tracked-server-item').forEach(itemEl => {
            const key = itemEl.dataset.serverKey;
            const srv = servers.find(s => getServerTelemetryKey(s) === key);
            if (srv) applyWardenBlockedStateToCard(itemEl, srv);
        });
    }

    function formatServerTitleHtml(name, server) {
        const resolved = resolveServerDisplayName(server || { name });
        if (isMainMychalServer(server) || resolved.toUpperCase() === 'MYCHAL SMP') {
            return '<span class="brand-mychal-blue">MYCHAL</span> <span class="brand-smp-white">SMP</span>';
        }
        if (isOfficialPvpServer(server) && resolved.toUpperCase() === 'MYCHAL PVP') {
            return '<span class="brand-mychal-blue">MYCHAL</span> <span class="brand-smp-white">PvP</span>';
        }
        return escapeHtml(resolved);
    }

    const SERVER_HOVER_EXPAND_DELAY_MS = 520;
    const SERVER_HOVER_COLLAPSE_DELAY_MS = 1800;
    let activeMorphedServerKey = null;
    let pendingHoverExpandKey = null;
    let serverHoverExpandTimer = null;
    let serverHoverCollapseTimer = null;
    let serverHoverWatchTimer = null;
    let lastExpandedHoverAt = 0;
    let trackedListGlobalListenersBound = false;

    function clearPendingServerExpand() {
        if (serverHoverExpandTimer) {
            clearTimeout(serverHoverExpandTimer);
            serverHoverExpandTimer = null;
        }
        pendingHoverExpandKey = null;
    }

    function clearServerCollapseTimer() {
        if (serverHoverCollapseTimer) {
            clearTimeout(serverHoverCollapseTimer);
            serverHoverCollapseTimer = null;
        }
    }

    function stopServerHoverWatch() {
        if (serverHoverWatchTimer) {
            clearInterval(serverHoverWatchTimer);
            serverHoverWatchTimer = null;
        }
    }

    function startServerHoverWatch() {
        stopServerHoverWatch();
        lastExpandedHoverAt = Date.now();
        serverHoverWatchTimer = setInterval(() => {
            if (!activeMorphedServerKey || !trackedServersList) {
                stopServerHoverWatch();
                return;
            }
            const expandedEl = trackedServersList.querySelector(
                `.tracked-server-item[data-server-key="${CSS.escape(activeMorphedServerKey)}"]`
            );
            if (!expandedEl) {
                setTrackedServerExpanded(null);
                return;
            }
            if (expandedEl.matches(':hover')) {
                lastExpandedHoverAt = Date.now();
            } else if (Date.now() - lastExpandedHoverAt >= SERVER_HOVER_COLLAPSE_DELAY_MS) {
                setTrackedServerExpanded(null);
            }
        }, 300);
    }

    function resetServerHoverState() {
        clearPendingServerExpand();
        clearServerCollapseTimer();
        setTrackedServerExpanded(null);
    }

    function scheduleServerCollapse(expectedKey) {
        clearServerCollapseTimer();
        if (!expectedKey) return;
        serverHoverCollapseTimer = setTimeout(() => {
            serverHoverCollapseTimer = null;
            if (!activeMorphedServerKey || activeMorphedServerKey !== expectedKey) return;
            const expandedEl = trackedServersList?.querySelector(
                `.tracked-server-item[data-server-key="${CSS.escape(expectedKey)}"]`
            );
            if (!expandedEl || !expandedEl.matches(':hover')) {
                setTrackedServerExpanded(null);
            }
        }, SERVER_HOVER_COLLAPSE_DELAY_MS);
    }

    function isOverTrackedActionBtn(target) {
        return Boolean(target && typeof target.closest === 'function' && target.closest('.btn-quick-join, .btn-del-server'));
    }

    function buildTrackedTelemetryHtml(server, isPinging) {
        const tel = liveServerTelemetry.get(getServerTelemetryKey(server));
        let playersHtml = '<span class="stat-val">-- / --</span>';
        let pingText = '-- ms';
        let versionText = '---';

        if (isPinging) {
            playersHtml = '<span class="stat-val">Ověřuji…</span>';
            pingText = '…';
            versionText = '…';
        } else if (tel && tel.online) {
            playersHtml = `<span class="stat-val stat-green">${tel.playersOnline} / ${tel.playersMax}</span>`;
            pingText = typeof tel.latency === 'number' ? `${tel.latency} ms` : '-- ms';
            versionText = formatServerBannerVersion(tel.version);
        } else if ((tel && tel.online === false) || server?.online === false) {
            playersHtml = '<span class="stat-val stat-red">Offline</span>';
        }

        return `
            <div class="banner-stat">
                <span class="stat-lbl">HRÁČI</span>
                ${playersHtml}
            </div>
            <div class="banner-stat">
                <span class="stat-lbl">ODEZVA</span>
                <span class="stat-val">${escapeHtml(pingText)}</span>
            </div>
            <div class="banner-stat">
                <span class="stat-lbl">VERZE</span>
                <span class="stat-val stat-blue">${escapeHtml(versionText)}</span>
            </div>
        `;
    }

    function patchTrackedCardTelemetry(key, isPinging = false) {
        if (!trackedServersList || !key) return;
        const card = trackedServersList.querySelector(`.tracked-server-item[data-server-key="${CSS.escape(key)}"]`);
        if (!card) return;
        const server = (currentConfig.servers || []).find(s => getServerTelemetryKey(s) === key);
        if (!server) return;

        const telRow = card.querySelector('.tracked-telemetry-row');
        if (telRow) {
            telRow.innerHTML = buildTrackedTelemetryHtml(server, isPinging);
        }
        const iconEl = card.querySelector('.item-server-icon');
        if (iconEl && !isMainMychalServer(server) && server.icon) {
            iconEl.src = server.icon;
        }
    }

    function setTrackedServerExpanded(key, isClickFast = false) {
        activeMorphedServerKey = key;
        if (!key) {
            stopServerHoverWatch();
        } else {
            startServerHoverWatch();
        }
        if (!trackedServersList) return;
        trackedServersList.querySelectorAll('.tracked-server-item').forEach(el => {
            const expanded = !!key && el.dataset.serverKey === key;
            el.classList.toggle('is-click-fast', expanded && isClickFast);
            el.classList.toggle('is-expanded', expanded);
        });
    }

    async function pingTrackedServerLive(server) {
        if (!server || !server.ip || !window.api || !window.api.pingServer) return;
        const key = getServerTelemetryKey(server);
        const existing = liveServerTelemetry.get(key);
        if (existing && (Date.now() - existing.checkedAt) < 4000) {
            patchTrackedCardTelemetry(key, false);
            return;
        }

        patchTrackedCardTelemetry(key, !existing);
        try {
            const res = await window.api.pingServer(server.ip, Number(server.port) || 25565);
            storeServerTelemetry(server, res);
            let changed = false;
            if (res && res.online) {
                if (server.online !== true || (res.favicon && server.icon !== res.favicon)) {
                    server.online = true;
                    if (res.favicon && !isMainMychalServer(server)) server.icon = res.favicon;
                    changed = true;
                }
            } else if (server.online !== false) {
                server.online = false;
                changed = true;
            }
            patchTrackedCardTelemetry(key, false);
            if (changed) {
                try { await window.api.saveConfig({ servers: currentConfig.servers }); } catch (_) { }
            }
        } catch (_) {
            storeServerTelemetry(server, null);
            patchTrackedCardTelemetry(key, false);
        }
    }

    function renderServerTracker() {
        if (!trackedServersList) return;
        const servers = getSortedServers();

        if (!trackedListGlobalListenersBound) {
            trackedListGlobalListenersBound = true;
            trackedServersList.addEventListener('pointerleave', () => {
                clearPendingServerExpand();
                if (activeMorphedServerKey) {
                    scheduleServerCollapse(activeMorphedServerKey);
                }
            });
            window.addEventListener('blur', resetServerHoverState);
            document.addEventListener('visibilitychange', () => {
                if (document.hidden) resetServerHoverState();
            });
        }

        const existingItems = Array.from(trackedServersList.querySelectorAll(':scope > .tracked-server-item'));
        const nextKeys = servers.map(s => getServerTelemetryKey(s));
        const sameOrder = existingItems.length === nextKeys.length &&
            existingItems.every((el, idx) => el.dataset.serverKey === nextKeys[idx]);

        if (sameOrder && existingItems.length > 0) {
            servers.forEach((s, idx) => {
                const key = nextKeys[idx];
                const itemEl = existingItems[idx];
                const isMychal = isMainMychalServer(s);
                const rawIp = String(s.ip || '').trim();
                const port = Number(s.port) || 25565;
                const joinAddr = (port !== 25565 && !rawIp.includes(':')) ? `${rawIp}:${port}` : rawIp;
                const playCount = Number(s.playCount) || 0;
                const playSec = Number(s.playtimeSeconds) || 0;
                const metaParts = playCount > 0
                    ? [`${playCount}× hráno`, `${formatPlaytime(playSec)} odehráno`]
                    : ['Zatím nehráno'];
                const ipEl = itemEl.querySelector('.item-ip');
                if (ipEl) {
                    ipEl.innerHTML = `${escapeHtml(joinAddr)} <span class="server-play-meta">• ${metaParts.join(' • ')}</span>`;
                }
                const iconWrap = itemEl.querySelector('.tracked-server-icon-wrap');
                if (iconWrap) {
                    const existingCross = iconWrap.querySelector('.server-offline-cross-badge');
                    const shouldCross = !isMychal && s.online === false;
                    if (shouldCross && !existingCross) {
                        iconWrap.insertAdjacentHTML('beforeend', '<span class="server-offline-cross-badge" title="Server neodpovídá / je offline"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg></span>');
                    } else if (!shouldCross && existingCross) {
                        existingCross.remove();
                    }
                }
                patchTrackedCardTelemetry(key, false);
            });
            return;
        }

        trackedServersList.innerHTML = servers.map(s => {
            const isMychal = isMainMychalServer(s);
            const rawIp = String(s.ip || '').trim();
            const port = Number(s.port) || 25565;
            const joinAddr = (port !== 25565 && !rawIp.includes(':')) ? `${rawIp}:${port}` : rawIp;
            const key = getServerTelemetryKey(s);
            const isExpanded = activeMorphedServerKey === key;
            const iconSrc = isMychal ? 'assets/server-icon.png' : (s.icon || 'assets/server-icon.png');
            const offlineCross = (!isMychal && s.online === false)
                ? '<span class="server-offline-cross-badge" title="Server neodpovídá / je offline"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg></span>'
                : '';
            const playCount = Number(s.playCount) || 0;
            const playSec = Number(s.playtimeSeconds) || 0;
            const metaParts = [];
            if (playCount > 0) {
                metaParts.push(`${playCount}× hráno`);
                metaParts.push(`${formatPlaytime(playSec)} odehráno`);
            } else {
                metaParts.push('Zatím nehráno');
            }
            const playMeta = `<span class="server-play-meta">• ${metaParts.join(' • ')}</span>`;
            const isBlocked = isQuickJoinBlockedForServer(s);
            const quickJoinTitle = isBlocked
                ? `Zablokováno · ${currentIllegalMods.length} nepovolených módů`
                : 'Připojit se';
            return `
                <div class="tracked-server-item ${isExpanded ? 'is-expanded' : ''}" data-server-key="${escapeHtml(key)}">
                    <div class="tracked-server-main">
                        <div class="tracked-server-icon-wrap" style="position: relative; flex-shrink: 0;">
                            <img src="${escapeHtml(iconSrc)}" class="item-server-icon" onerror="this.src='assets/server-icon.png'">
                            ${offlineCross}
                        </div>
                        <div class="item-info">
                            <div class="item-name-row">
                                <span class="item-name">${formatServerTitleHtml(s.name, s)}</span>
                                ${!isMychal ? `<button class="btn-del-server" data-server-id="${escapeHtml(s.id)}" title="Odebrat server"><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>` : ''}
                            </div>
                            <div class="item-ip">${escapeHtml(joinAddr)} ${playMeta}</div>
                        </div>
                        <div class="tracked-server-actions">
                            <button class="btn-quick-join${isBlocked ? ' is-warden-blocked' : ''}" data-server="${escapeHtml(joinAddr)}" title="${escapeHtml(quickJoinTitle)}" aria-label="${escapeHtml(quickJoinTitle)}">
                                ${isBlocked ? PLAY_BLOCKED_ICON_SVG : PLAY_ICON_SVG}
                            </button>
                        </div>
                    </div>
                    <div class="tracked-server-morph-drawer">
                        <div class="tracked-server-morph-inner">
                            <div class="tracked-telemetry-row">
                                ${buildTrackedTelemetryHtml(s, false)}
                            </div>
                            <button type="button" class="mc-btn mc-btn-quickplay btn-morph-join${isBlocked ? ' is-warden-blocked' : ''}" data-server="${escapeHtml(joinAddr)}">
                                ${isBlocked
                                    ? `<span>${PLAY_BLOCKED_ICON_SVG}VYŘEŠIT MÓDY (${currentIllegalMods.length})</span>`
                                    : '<span><svg class="ui-icon-svg ui-icon-svg--sm btn-quickplay-icon" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>PŘIPOJIT SE</span>'}
                            </button>
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        // Bind quick join & morphed join buttons
        trackedServersList.querySelectorAll('.btn-quick-join, .btn-morph-join').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                handleQuickJoinServer(btn.dataset.server);
            });
        });

        // Bind delete buttons
        trackedServersList.querySelectorAll('.btn-del-server').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const sid = btn.dataset.serverId;
                deleteServer(sid);
            });
        });

        // Bind intentional hover-dwell morph & live ping (excluded over Hrát / × buttons)
        trackedServersList.querySelectorAll('.tracked-server-item').forEach(itemEl => {
            const key = itemEl.dataset.serverKey;
            const serverObj = servers.find(s => getServerTelemetryKey(s) === key);

            const evaluateHoverExpand = (targetEl) => {
                if (isOverTrackedActionBtn(targetEl) || itemEl.querySelector('.btn-quick-join:hover, .btn-del-server:hover')) {
                    if (pendingHoverExpandKey === key) {
                        clearPendingServerExpand();
                    }
                    return;
                }

                if (activeMorphedServerKey === key) {
                    clearServerCollapseTimer();
                    lastExpandedHoverAt = Date.now();
                    return;
                }

                if (pendingHoverExpandKey === key && serverHoverExpandTimer) {
                    return;
                }

                clearPendingServerExpand();
                pendingHoverExpandKey = key;
                serverHoverExpandTimer = setTimeout(() => {
                    serverHoverExpandTimer = null;
                    pendingHoverExpandKey = null;
                    if (!itemEl.isConnected || !itemEl.matches(':hover')) return;
                    if (itemEl.querySelector('.btn-quick-join:hover, .btn-del-server:hover')) return;
                    clearServerCollapseTimer();
                    setTrackedServerExpanded(key);
                    pingTrackedServerLive(serverObj);
                }, SERVER_HOVER_EXPAND_DELAY_MS);
            };

            itemEl.addEventListener('pointerenter', (e) => {
                clearServerCollapseTimer();
                const activePid = resolveLaunchProfileId();
                const targetProf = activePid ? (currentConfig.profiles || []).find(p => p.id === activePid) : null;
                if (targetProf && !isRunning && !isLaunching && !isComingSoonProfile(targetProf) && typeof prewarmLaunchEnvironment === 'function') {
                    prewarmLaunchEnvironment(activePid);
                }
                if (activeMorphedServerKey === key) {
                    lastExpandedHoverAt = Date.now();
                    pingTrackedServerLive(serverObj);
                    return;
                }
                evaluateHoverExpand(e.target);
            });

            itemEl.addEventListener('pointerover', (e) => {
                evaluateHoverExpand(e.target);
            });

            itemEl.addEventListener('pointerleave', () => {
                if (pendingHoverExpandKey === key) {
                    clearPendingServerExpand();
                }
                if (activeMorphedServerKey === key) {
                    scheduleServerCollapse(key);
                }
            });

            // Instant click-to-expand with snappy spring animation (leaves hover-dwell unchanged)
            itemEl.addEventListener('click', (e) => {
                if (isOverTrackedActionBtn(e.target) || e.target?.closest?.('.btn-morph-join')) {
                    return;
                }
                clearPendingServerExpand();
                clearServerCollapseTimer();
                if (activeMorphedServerKey === key) {
                    setTrackedServerExpanded(null, true);
                } else {
                    lastExpandedHoverAt = Date.now();
                    setTrackedServerExpanded(key, true);
                    pingTrackedServerLive(serverObj);
                }
            });
        });

        if (activeMorphedServerKey) {
            startServerHoverWatch();
        }
    }

    function formatPlayerCountLabel(count) {
        const n = Math.max(0, Math.floor(Number(count) || 0));
        const unit = n === 1 ? 'hráč' : (n >= 2 && n <= 4 ? 'hráči' : 'hráčů');
        return `<span class="server-metric-num">${n.toLocaleString('cs-CZ')}</span> ${unit}`;
    }

    let serversSearchQuery = '';
    let serversFilterMode = 'all';
    let editingServerId = null;
    let serversToolbarListenersBound = false;

    function getEffectiveServerOnline(s) {
        const tel = liveServerTelemetry.get(getServerTelemetryKey(s));
        return tel ? tel.online : (typeof s.online === 'boolean' ? s.online : null);
    }

    function bindServersToolbarControls() {
        if (serversToolbarListenersBound) return;
        serversToolbarListenersBound = true;

        const searchInput = document.getElementById('serversSearchInput');
        const clearBtn = document.getElementById('btnClearServersSearch');
        const syncClear = () => {
            const hasVal = Boolean(searchInput && searchInput.value.length > 0);
            if (clearBtn) clearBtn.style.display = hasVal ? 'inline-flex' : 'none';
            const wrap = searchInput?.closest('.servers-search-wrap');
            if (wrap) wrap.classList.toggle('has-value', hasVal);
        };

        if (searchInput) {
            searchInput.addEventListener('input', () => {
                serversSearchQuery = searchInput.value.trim().toLowerCase();
                syncClear();
                renderServersFullTab();
            });
            searchInput.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && searchInput.value) {
                    e.preventDefault();
                    searchInput.value = '';
                    serversSearchQuery = '';
                    syncClear();
                    renderServersFullTab();
                }
            });
        }

        if (clearBtn && searchInput) {
            clearBtn.addEventListener('click', () => {
                searchInput.value = '';
                serversSearchQuery = '';
                syncClear();
                renderServersFullTab();
                searchInput.focus();
            });
        }

        document.querySelectorAll('input[name="serversFilter"]').forEach(radio => {
            radio.addEventListener('change', () => {
                if (!radio.checked) return;
                serversFilterMode = radio.value || 'all';
                if (typeof syncRadioSegIndicator === 'function') {
                    syncRadioSegIndicator('#serversFilterSeg', 'serversFilterIndicator');
                }
                renderServersFullTab();
            });
        });

        window.addEventListener('resize', () => {
            if (typeof isTabPaneVisible === 'function' && isTabPaneVisible('servers') && typeof syncRadioSegIndicator === 'function') {
                syncRadioSegIndicator('#serversFilterSeg', 'serversFilterIndicator');
            }
        });

        syncClear();
    }

    function parseServerHostPort(rawInput) {
        const trimmed = String(rawInput || '').trim();
        if (!trimmed) return { ip: '', port: 25565 };
        if (trimmed.includes(':') && !trimmed.startsWith('[')) {
            const parts = trimmed.split(':');
            if (parts.length === 2) {
                const parsedPort = parseInt(parts[1], 10);
                if (!isNaN(parsedPort) && parsedPort > 0 && parsedPort <= 65535) {
                    return { ip: parts[0].trim(), port: parsedPort };
                }
            }
        }
        return { ip: trimmed, port: 25565 };
    }

    function renderServersFullTab() {
        const fullList = document.getElementById('serversFullList');
        if (!fullList) return;
        bindServersToolbarControls();

        const allServers = getSortedServers();
        const toolbarEl = document.querySelector('.servers-toolbar');
        if (toolbarEl) {
            toolbarEl.style.display = allServers.length > 0 ? '' : 'none';
        }

        if (!allServers || allServers.length === 0) {
            fullList.innerHTML = `
                <div class="servers-empty-state">
                    <span class="servers-empty-icon" aria-hidden="true">
                        <svg class="ui-icon-svg ui-icon-svg--lg" viewBox="0 0 24 24">
                            <rect x="3" y="4" width="18" height="6" rx="1.5"></rect>
                            <rect x="3" y="14" width="18" height="6" rx="1.5"></rect>
                            <line x1="7" y1="7" x2="7.01" y2="7"></line>
                            <line x1="7" y1="17" x2="7.01" y2="17"></line>
                        </svg>
                    </span>
                    <strong class="servers-empty-title">Žádné uložené servery</strong>
                    <p class="servers-empty-desc">Přidej si svůj první server nebo obnov stav připojení.</p>
                    <button type="button" class="mc-btn mc-btn-primary btn-compact" id="btnEmptyAddServer">
                        <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                            <line x1="12" y1="5" x2="12" y2="19"></line>
                            <line x1="5" y1="12" x2="19" y2="12"></line>
                        </svg>
                        <span>Přidat server</span>
                    </button>
                </div>
            `;
            const btnEmpty = document.getElementById('btnEmptyAddServer');
            if (btnEmpty) btnEmpty.addEventListener('click', openAddServerModal);
            return;
        }

        const filteredServers = allServers.filter(s => {
            if (serversFilterMode === 'pinned' && !s.pinned) return false;
            if (serversFilterMode === 'online' && getEffectiveServerOnline(s) !== true) return false;
            if (serversSearchQuery) {
                const hayName = resolveServerDisplayName(s).toLowerCase();
                const hayRaw = String(s.name || '').toLowerCase();
                const hayIp = String(s.ip || '').toLowerCase();
                if (!hayName.includes(serversSearchQuery) && !hayRaw.includes(serversSearchQuery) && !hayIp.includes(serversSearchQuery)) {
                    return false;
                }
            }
            return true;
        });

        if (filteredServers.length === 0) {
            const emptyMsg = serversFilterMode === 'pinned'
                ? 'Zatím nemáš připnutý žádný server.'
                : (serversFilterMode === 'online'
                    ? 'Žádný server teď neodpovídá jako online.'
                    : 'Pro zadané hledání se nenašel žádný server.');
            fullList.innerHTML = `
                <div class="servers-empty-state servers-empty-state--compact">
                    <strong class="servers-empty-title">Nic nenalezeno</strong>
                    <p class="servers-empty-desc">${escapeHtml(emptyMsg)}</p>
                    <button type="button" class="mc-btn mc-btn-secondary btn-compact" id="btnResetServersFilter">Zrušit filtry</button>
                </div>
            `;
            const resetBtn = document.getElementById('btnResetServersFilter');
            if (resetBtn) {
                resetBtn.addEventListener('click', () => {
                    serversSearchQuery = '';
                    serversFilterMode = 'all';
                    const searchInput = document.getElementById('serversSearchInput');
                    const clearBtn = document.getElementById('btnClearServersSearch');
                    if (searchInput) {
                        searchInput.value = '';
                        searchInput.closest('.servers-search-wrap')?.classList.remove('has-value');
                    }
                    if (clearBtn) clearBtn.style.display = 'none';
                    const allRadio = document.querySelector('input[name="serversFilter"][value="all"]');
                    if (allRadio) allRadio.checked = true;
                    if (typeof syncRadioSegIndicator === 'function') {
                        syncRadioSegIndicator('#serversFilterSeg', 'serversFilterIndicator');
                    }
                    renderServersFullTab();
                });
            }
            return;
        }

        const rowsHtml = filteredServers.map(s => {
            const rawIp = String(s.ip || '').trim();
            const isMainMychal = isMainMychalServer(s);
            const isOfficial = isMainMychal || isOfficialPvpServer(s);
            const isPinned = !!s.pinned;
            const isEditing = !isMainMychal && editingServerId === s.id;
            const port = Number(s.port) || 25565;
            const displayAddr = (port !== 25565 && !rawIp.includes(':')) ? `${rawIp}:${port}` : rawIp;
            const resolvedName = resolveServerDisplayName(s);
            const iconSrc = isOfficial ? 'assets/server-icon.png' : (s.icon || 'assets/server-icon.png');
            const tel = liveServerTelemetry.get(getServerTelemetryKey(s));
            const effectiveOnline = getEffectiveServerOnline(s);

            const statusLabel = effectiveOnline === true
                ? '<span class="server-status-label is-online">Online</span>'
                : (effectiveOnline === false
                    ? '<span class="server-status-label is-offline">Offline</span>'
                    : '<span class="server-status-label is-checking">Ověřuji…</span>');
            const statusDotClass = effectiveOnline === true ? 'online' : (effectiveOnline === false ? 'offline' : '');

            const specSegments = [
                `<span class="server-spec-item">${statusLabel}</span>`
            ];

            if (effectiveOnline === true && typeof tel?.playersOnline === 'number') {
                specSegments.push(`<span class="server-spec-item">${formatPlayerCountLabel(tel.playersOnline)}</span>`);
            }

            if (effectiveOnline === true && typeof tel?.latency === 'number') {
                specSegments.push(`<span class="server-spec-item server-spec-ping"><span class="server-metric-num">${Math.round(tel.latency)}</span> ms</span>`);
            }

            const infoHtml = isEditing
                ? `
                    <form class="server-inline-edit-form" data-server-id="${escapeHtml(s.id)}">
                        <div class="server-inline-edit-fields">
                            <input type="text" class="server-edit-input server-edit-name-input" value="${escapeHtml(resolvedName)}" placeholder="Název serveru" maxlength="48" autocomplete="off" spellcheck="false" aria-label="Název serveru">
                            <input type="text" class="server-edit-input server-edit-ip-input" value="${escapeHtml(displayAddr)}" placeholder="IP adresa serveru" maxlength="128" autocomplete="off" spellcheck="false" aria-label="IP adresa serveru">
                        </div>
                        <div class="server-inline-edit-actions">
                            <button type="submit" class="mc-btn mc-btn-primary btn-compact server-edit-save-btn">Uložit</button>
                            <button type="button" class="mc-btn mc-btn-secondary btn-compact server-edit-cancel-btn">Zrušit</button>
                        </div>
                    </form>
                `
                : `
                    <div class="server-arch-head">
                        <span class="server-full-name${!isMainMychal ? ' is-editable' : ''}" ${!isMainMychal ? `data-edit-server-id="${escapeHtml(s.id)}" title="Dvojklikem upravíš server"` : ''}>${formatServerTitleHtml(s.name, s)}</span>
                        ${isOfficial ? '<span class="server-official-kicker">Oficiální</span>' : ''}
                    </div>
                    <div class="server-spec-bar">
                        <button type="button" class="server-ip-copy-btn" data-copy-ip="${escapeHtml(displayAddr)}" title="Zkopírovat adresu serveru">
                            <span>${escapeHtml(displayAddr)}</span>
                            <svg class="ui-icon-svg ui-icon-svg--xs copy-ip-icon" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                        </button>
                        <span class="server-spec-sep"></span>
                        ${specSegments.join('<span class="server-spec-sep"></span>')}
                    </div>
                `;

            return `
                <article class="server-arch-card ${isOfficial ? 'server-arch-card--official' : ''} ${isEditing ? 'is-editing' : ''}">
                    <div class="server-arch-icon-wrap">
                        <img src="${escapeHtml(iconSrc)}" class="server-full-icon" onerror="this.src='assets/server-icon.png'" alt="${escapeHtml(resolvedName)}">
                        <span class="server-arch-status-anchor"><span class="status-dot ${statusDotClass}"></span></span>
                    </div>
                    <div class="server-arch-info">
                        ${infoHtml}
                    </div>
                    ${isEditing ? '' : `
                    <div class="server-arch-actions">
                        <button type="button" class="server-icon-btn server-secondary-action btn-pin-server ${isPinned ? 'is-pinned' : ''}" data-server-id="${escapeHtml(s.id)}" title="${isPinned ? 'Odepnout server' : 'Připnout server nahoru'}" aria-label="${isPinned ? 'Odepnout server' : 'Připnout server'}">
                            <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><line x1="12" y1="17" x2="12" y2="22"></line><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.89A2 2 0 0 1 15 10.77V5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v5.77a2 2 0 0 1-1.11 1.79l-1.78.89A2 2 0 0 0 5 15.24V17z"></path></svg>
                        </button>
                        ${!isMainMychal ? `<button type="button" class="server-icon-btn server-secondary-action btn-edit-server" data-server-id="${escapeHtml(s.id)}" title="Upravit server" aria-label="Upravit server"><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg></button>` : ''}
                        ${!isMainMychal ? `<button type="button" class="server-icon-btn server-secondary-action is-danger btn-del-server" data-server-id="${escapeHtml(s.id)}" title="Odstranit server" aria-label="Odstranit server"><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg></button>` : ''}
                        <button type="button" class="mc-btn btn-quick-join btn-server-join btn-server-join--icon ${isOfficial ? 'btn-server-join--primary' : 'btn-server-join--secondary'}" data-server="${escapeHtml(displayAddr)}" title="Připojit se na server" aria-label="Hrát">
                            <svg class="server-play-tri-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5.6a1.3 1.3 0 0 1 1.98-1.1l10.2 6.4a1.3 1.3 0 0 1 0 2.2l-10.2 6.4A1.3 1.3 0 0 1 7 18.4V5.6z"></path></svg>
                        </button>
                    </div>
                    `}
                </article>
            `;
        }).join('');

        fullList.innerHTML = `<div class="servers-roster-surface">${rowsHtml}</div>`;

        // Inline Edit Form wiring
        const activeForm = fullList.querySelector('.server-inline-edit-form');
        if (activeForm) {
            const nameInput = activeForm.querySelector('.server-edit-name-input');
            const ipInput = activeForm.querySelector('.server-edit-ip-input');
            const cancelBtn = activeForm.querySelector('.server-edit-cancel-btn');
            const sid = activeForm.dataset.serverId;

            const cancelEdit = () => {
                editingServerId = null;
                renderServersFullTab();
            };

            if (cancelBtn) cancelBtn.addEventListener('click', cancelEdit);

            [nameInput, ipInput].forEach(inp => {
                if (!inp) return;
                inp.addEventListener('keydown', (e) => {
                    if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelEdit();
                    }
                });
            });

            activeForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                const servers = currentConfig.servers || [];
                const target = servers.find(item => item.id === sid);
                if (!target) {
                    cancelEdit();
                    return;
                }
                const nextName = String(nameInput?.value || '').trim();
                const parsed = parseServerHostPort(ipInput?.value || '');
                if (!parsed.ip) {
                    showToast('Zadej platnou IP adresu serveru.', 'error');
                    ipInput?.focus();
                    return;
                }
                const oldIp = String(target.ip || '').trim().toLowerCase();
                const oldPort = Number(target.port) || 25565;
                const endpointChanged = oldIp !== parsed.ip.toLowerCase() || oldPort !== parsed.port;

                target.name = nextName || parsed.ip;
                target.ip = parsed.ip;
                target.port = parsed.port;

                if (endpointChanged) {
                    target.online = undefined;
                    target.icon = undefined;
                }

                editingServerId = null;
                try {
                    await window.api.saveConfig({ servers });
                    renderServerTracker();
                    renderServersFullTab();
                    showToast('Server uložen.', 'success');
                    if (endpointChanged) {
                        pingAllServersLive(true);
                    }
                } catch (err) {
                    console.warn('[SERVERS] Nepodařilo se uložit úpravu serveru:', err);
                    showToast('Server se nepodařilo uložit.', 'error');
                }
            });

            setTimeout(() => {
                nameInput?.focus();
                nameInput?.select();
            }, 0);
        }

        // Inline IP Copy feedback
        fullList.querySelectorAll('.server-ip-copy-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const ipVal = btn.dataset.copyIp;
                if (!ipVal) return;
                try {
                    if (navigator.clipboard && navigator.clipboard.writeText) {
                        await navigator.clipboard.writeText(ipVal);
                    } else {
                        throw new Error('clipboard unavailable');
                    }
                } catch (_) {
                    const ta = document.createElement('textarea');
                    ta.value = ipVal;
                    ta.setAttribute('readonly', '');
                    ta.style.position = 'fixed';
                    ta.style.opacity = '0';
                    document.body.appendChild(ta);
                    ta.select();
                    try { document.execCommand('copy'); } catch (_) { }
                    document.body.removeChild(ta);
                }
                if (btn._copyResetTimer) clearTimeout(btn._copyResetTimer);
                btn.classList.add('is-copied');
                btn.innerHTML = '<span>Zkopírováno</span><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" stroke-width="2.5"><polyline points="20 6 9 17 4 12"></polyline></svg>';
                btn._copyResetTimer = setTimeout(() => {
                    btn.classList.remove('is-copied');
                    btn.innerHTML = `<span>${escapeHtml(ipVal)}</span><svg class="ui-icon-svg ui-icon-svg--xs copy-ip-icon" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;
                }, 1800);
            });
        });

        // Edit button & double-click name to rename
        fullList.querySelectorAll('.btn-edit-server').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                editingServerId = btn.dataset.serverId;
                renderServersFullTab();
            });
        });

        fullList.querySelectorAll('.server-full-name.is-editable').forEach(nameEl => {
            nameEl.addEventListener('dblclick', (e) => {
                e.stopPropagation();
                const sid = nameEl.dataset.editServerId;
                if (!sid) return;
                editingServerId = sid;
                renderServersFullTab();
            });
        });

        // Pin toggles
        fullList.querySelectorAll('.btn-pin-server').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                togglePinServer(btn.dataset.serverId);
            });
        });

        // Bind quick join buttons
        fullList.querySelectorAll('.btn-quick-join').forEach(btn => {
            btn.addEventListener('click', () => handleQuickJoinServer(btn.dataset.server));
        });

        // Bind delete buttons
        fullList.querySelectorAll('.btn-del-server').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const sid = btn.dataset.serverId;
                deleteServer(sid);
            });
        });
    }

    let serversPingInFlight = null;
    async function pingAllServersLive(force = false) {
        if (serversPingInFlight) return serversPingInFlight;
        const refreshBtn = document.getElementById('btnRefreshServersStatus');
        if (refreshBtn) refreshBtn.classList.add('is-refreshing');

        serversPingInFlight = (async () => {
            const servers = currentConfig.servers || [];
            let hasConfigChanges = false;

            const applyServerPingResult = (s, res) => {
                storeServerTelemetry(s, res);
                if (res && res.online) {
                    if (s.online !== true || (res.favicon && s.icon !== res.favicon)) {
                        s.online = true;
                        if (res.favicon) s.icon = res.favicon;
                        hasConfigChanges = true;
                    }
                } else if (s.online !== false) {
                    s.online = false;
                    hasConfigChanges = true;
                }
            };

            if (servers.length > 0 && window.api && typeof window.api.pingServersBatch === 'function') {
                try {
                    const targets = servers.map(s => ({ ip: s.ip, port: Number(s.port) || 25565 }));
                    const batch = await window.api.pingServersBatch(targets, force);
                    const results = Array.isArray(batch?.results) ? batch.results : [];
                    servers.forEach((s, idx) => {
                        applyServerPingResult(s, results[idx]?.status || null);
                    });
                } catch (_) {
                    servers.forEach(s => applyServerPingResult(s, null));
                }
            } else {
                await Promise.allSettled(servers.map(async (s) => {
                    try {
                        const res = await window.api.pingServer(s.ip, s.port || 25565, force);
                        applyServerPingResult(s, res);
                    } catch (_) {
                        applyServerPingResult(s, null);
                    }
                }));
            }

            renderServerTracker();
            if (isTabPaneVisible('servers') && !editingServerId) {
                renderServersFullTab();
            }
            if (hasConfigChanges) {
                try { await window.api.saveConfig({ servers: currentConfig.servers }); } catch (_) { }
            }
        })().finally(() => {
            serversPingInFlight = null;
            if (refreshBtn) refreshBtn.classList.remove('is-refreshing');
        });

        return serversPingInFlight;
    }

    function pingCustomServersInBackground() {
        return pingAllServersLive();
    }

    async function togglePinServer(serverId) {
        const servers = currentConfig.servers || [];
        const target = servers.find(s => s.id === serverId);
        if (target) {
            target.pinned = !target.pinned;
            await window.api.saveConfig({ servers });
            renderServerTracker();
            renderServersFullTab();
            showToast(target.pinned ? `Server "${resolveServerDisplayName(target)}" připnut.` : `Server "${resolveServerDisplayName(target)}" odepnut.`, 'info');
        }
    }

    async function deleteServer(serverId) {
        const servers = currentConfig.servers || [];
        const target = servers.find(s => s.id === serverId);
        if (!target) return;
        const label = resolveServerDisplayName(target);
        const confirmed = await showConfirmModal({
            title: 'Smazat server?',
            message: `Opravdu chceš smazat server "${label}" ze seznamu?`,
            confirmText: 'Smazat',
            danger: true
        });
        if (confirmed) {
            if (editingServerId === serverId) editingServerId = null;
            const filtered = servers.filter(s => s.id !== serverId);
            currentConfig.servers = filtered;
            await window.api.saveConfig({ servers: filtered });
            renderServerTracker();
            renderServersFullTab();
            showToast(`Server "${label}" byl odebrán.`, 'info');
        }
    }

    // Modal Add Server controls
    const modalAddServer = document.getElementById('modalAddServer');
    const btnCloseAddServerModal = document.getElementById('btnCloseAddServerModal');
    const btnCancelAddServer = document.getElementById('btnCancelAddServer');
    const btnConfirmAddServer = document.getElementById('btnConfirmAddServer');
    const newServerNameInput = document.getElementById('newServerNameInput');
    const newServerIpInput = document.getElementById('newServerIpInput');
    const newServerPinnedCheck = document.getElementById('newServerPinnedCheck');
    const btnOpenAddServerTab = document.getElementById('btnOpenAddServerTab');
    const btnRefreshServersStatus = document.getElementById('btnRefreshServersStatus');
    if (btnRefreshServersStatus) {
        btnRefreshServersStatus.addEventListener('click', () => {
            pingAllServersLive(true);
        });
    }

    const newServerPreviewCard = document.getElementById('newServerPreviewCard');
    const newServerPreviewPlaceholder = document.getElementById('newServerPreviewPlaceholder');
    const newServerPreviewIcon = document.getElementById('newServerPreviewIcon');
    const newServerOfflineCross = document.getElementById('newServerOfflineCross');
    const newServerStatusDot = document.getElementById('newServerStatusDot');
    const newServerStatusBadge = document.getElementById('newServerStatusBadge');
    const newServerPingDetails = document.getElementById('newServerPingDetails');
    let addServerPingDebounce = null;
    let addServerPingSeq = 0;
    let currentDetectedServerIcon = null;
    let currentDetectedServerOnline = false;

    function setPreviewIcon(src) {
        if (src) {
            if (newServerPreviewIcon) {
                newServerPreviewIcon.src = src;
                newServerPreviewIcon.style.display = 'block';
            }
            if (newServerPreviewPlaceholder) newServerPreviewPlaceholder.style.display = 'none';
        } else {
            if (newServerPreviewIcon) {
                newServerPreviewIcon.removeAttribute('src');
                newServerPreviewIcon.style.display = 'none';
            }
            if (newServerPreviewPlaceholder) newServerPreviewPlaceholder.style.display = 'inline-flex';
        }
    }

    function resetAddServerPreview() {
        if (addServerPingDebounce) clearTimeout(addServerPingDebounce);
        addServerPingSeq++;
        currentDetectedServerIcon = null;
        currentDetectedServerOnline = false;
        if (newServerPreviewCard) newServerPreviewCard.classList.remove('is-checking', 'is-online', 'is-offline');
        setPreviewIcon(null);
        if (newServerOfflineCross) newServerOfflineCross.style.display = 'none';
        if (newServerStatusDot) {
            newServerStatusDot.className = 'status-dot';
            newServerStatusDot.style.background = '#64748b';
        }
        if (newServerStatusBadge) {
            newServerStatusBadge.textContent = 'Zadej adresu serveru';
            newServerStatusBadge.style.color = '#94a3b8';
        }
        if (newServerPingDetails) {
            newServerPingDetails.textContent = 'Stav, latence a ikona';
        }
    }

    function openAddServerModal() {
        if (!modalAddServer) return;
        if (newServerNameInput) newServerNameInput.value = '';
        if (newServerIpInput) newServerIpInput.value = '';
        if (newServerPinnedCheck) newServerPinnedCheck.checked = true;
        resetAddServerPreview();
        modalAddServer.style.display = 'flex';
        setTimeout(() => newServerIpInput?.focus(), 50);
    }

    function closeAddServerModal() {
        if (modalAddServer) modalAddServer.style.display = 'none';
        resetAddServerPreview();
    }

    if (modalAddServer) {
        modalAddServer.addEventListener('click', (e) => {
            if (e.target === modalAddServer) closeAddServerModal();
        });
    }
    [newServerNameInput, newServerIpInput].forEach(inp => {
        if (!inp) return;
        inp.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && btnConfirmAddServer) {
                e.preventDefault();
                btnConfirmAddServer.click();
            }
        });
    });

    if (newServerIpInput) {
        newServerIpInput.addEventListener('input', () => {
            if (addServerPingDebounce) clearTimeout(addServerPingDebounce);
            const seq = ++addServerPingSeq;
            const val = newServerIpInput.value.trim();
            if (!val) {
                resetAddServerPreview();
                return;
            }

            if (newServerPreviewCard) {
                newServerPreviewCard.classList.remove('is-online', 'is-offline');
                newServerPreviewCard.classList.add('is-checking');
            }
            if (newServerOfflineCross) newServerOfflineCross.style.display = 'none';
            if (newServerStatusDot) {
                newServerStatusDot.className = 'status-dot';
                newServerStatusDot.style.background = '#0a67e5';
            }
            if (newServerStatusBadge) {
                newServerStatusBadge.innerHTML = '<span class="signal-bars" aria-hidden="true"><span></span><span></span><span></span></span><span>Ověřuji spojení...</span>';
                newServerStatusBadge.style.color = '#e2e8f0';
            }
            if (newServerPingDetails) {
                newServerPingDetails.textContent = val;
            }

            addServerPingDebounce = setTimeout(async () => {
                let cleanIp = val;
                let port = 25565;
                if (cleanIp.includes(':')) {
                    const parts = cleanIp.split(':');
                    cleanIp = parts[0].trim();
                    port = parseInt(parts[1], 10) || 25565;
                }

                try {
                    const status = await window.api.pingServer(cleanIp, port);
                    if (seq !== addServerPingSeq) return;
                    if (newServerPreviewCard) newServerPreviewCard.classList.remove('is-checking');
                    if (status && status.online) {
                        currentDetectedServerOnline = true;
                        currentDetectedServerIcon = status.favicon || null;
                        setPreviewIcon(status.favicon || null);
                        if (newServerPreviewCard) newServerPreviewCard.classList.add('is-online');
                        if (newServerOfflineCross) newServerOfflineCross.style.display = 'none';
                        if (newServerStatusDot) {
                            newServerStatusDot.className = 'status-dot';
                            newServerStatusDot.style.background = '#21DE00';
                        }
                        if (newServerStatusBadge) {
                            newServerStatusBadge.textContent = `Online · ${status.latency} ms · ${status.players.online}/${status.players.max}`;
                            newServerStatusBadge.style.color = '#21DE00';
                        }
                        if (newServerPingDetails) {
                            newServerPingDetails.textContent = status.motd ? status.motd.split('\n')[0].replace(/§./g, '').trim() : `${cleanIp}:${port}`;
                        }
                        if (newServerNameInput && !newServerNameInput.value.trim()) {
                            const suggested = status.motd ? status.motd.split('\n')[0].replace(/§./g, '').trim().slice(0, 32) : cleanIp;
                            newServerNameInput.value = suggested || cleanIp;
                        }
                    } else {
                        throw new Error('Server neodpovídá');
                    }
                } catch (e) {
                    if (seq !== addServerPingSeq) return;
                    currentDetectedServerOnline = false;
                    currentDetectedServerIcon = null;
                    setPreviewIcon(null);
                    if (newServerPreviewCard) {
                        newServerPreviewCard.classList.remove('is-checking', 'is-online');
                        newServerPreviewCard.classList.add('is-offline');
                    }
                    if (newServerOfflineCross) newServerOfflineCross.style.display = 'inline-flex';
                    if (newServerStatusDot) {
                        newServerStatusDot.className = 'status-dot offline';
                        newServerStatusDot.style.background = '#f51515';
                    }
                    if (newServerStatusBadge) {
                        newServerStatusBadge.textContent = 'Offline nebo neplatná adresa';
                        newServerStatusBadge.style.color = '#f51515';
                    }
                    if (newServerPingDetails) {
                        newServerPingDetails.textContent = 'Zkontroluj adresu nebo port';
                    }
                }
            }, 420);
        });
    }

    if (btnAddCustomServer) btnAddCustomServer.addEventListener('click', openAddServerModal);
    if (btnOpenAddServerTab) btnOpenAddServerTab.addEventListener('click', openAddServerModal);
    if (btnCloseAddServerModal) btnCloseAddServerModal.addEventListener('click', closeAddServerModal);
    if (btnCancelAddServer) btnCancelAddServer.addEventListener('click', closeAddServerModal);

    if (btnConfirmAddServer) {
        btnConfirmAddServer.addEventListener('click', async () => {
            const rawIp = newServerIpInput?.value?.trim() || '';
            if (!rawIp) {
                showToast('Zadej IP adresu serveru.', 'error');
                return;
            }

            let cleanIp = rawIp;
            let port = 25565;
            if (cleanIp.includes(':')) {
                const parts = cleanIp.split(':');
                cleanIp = parts[0].trim();
                port = parseInt(parts[1], 10) || 25565;
            }

            const rawName = newServerNameInput?.value?.trim() || cleanIp;
            const isPinned = !!(newServerPinnedCheck?.checked);

            const newServer = {
                id: 'srv-' + Date.now(),
                name: rawName,
                ip: cleanIp,
                port: port,
                pinned: isPinned,
                icon: currentDetectedServerIcon || null,
                online: currentDetectedServerOnline,
                addedAt: Date.now(),
                lastJoined: null,
                playCount: 0,
                playtimeSeconds: 0
            };

            const existing = currentConfig.servers || [];
            currentConfig.servers = [...existing, newServer];
            await window.api.saveConfig({ servers: currentConfig.servers });

            closeAddServerModal();
            renderServerTracker();
            renderServersFullTab();
            showToast(`Server "${rawName}" přidán${isPinned ? ' a připnut' : ''}.`, 'success');
        });
    }

    // ── Mod Safety Check & Quick Play Protection ──
    let currentIllegalMods = [];

    async function checkWardenProbe() {
        const profiles = currentConfig.profiles || [];
        if (profiles.length === 0 || !currentConfig.activeProfileId) {
            currentIllegalMods = [];
            syncWardenBlockedCardButtons();
            return;
        }

        try {
            const scan = await window.api.checkWardenProbe(currentConfig.activeProfileId);
            if (scan && !scan.clean) {
                currentIllegalMods = scan.illegalMods || [];
            } else {
                currentIllegalMods = [];
            }
        } catch (e) {
            console.error('[MOD CHECK] Kontrola selhala:', e);
        }
        syncWardenBlockedCardButtons();
    }

    function openWardenModal() {
        const modal = document.getElementById('wardenModal');
        const list = document.getElementById('wardenIllegalModsList');
        if (!modal) return;

        if (list) {
            if (currentIllegalMods.length === 0) {
                list.innerHTML = '<div class="cape-loading-hint">Nebyly nalezeny žádné nepovolené módy. Profil je čistý.</div>';
            } else {
                list.innerHTML = currentIllegalMods.map(m => `
                    <div class="illegal-mod-item">
                        <div class="illegal-mod-meta">
                            <div class="illegal-mod-name-row">
                                <span class="illegal-mod-name">${escapeHtml(m.modName || m.name || m.filename || 'Nepovolený mód')}</span>
                                <span class="illegal-mod-pill">${escapeHtml(m.categoryLabel || m.category || 'Nepovolený')}</span>
                            </div>
                            <span class="illegal-mod-file"><svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg> ${escapeHtml(m.filename || '')}</span>
                            <span class="illegal-mod-reason"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg> ${escapeHtml(m.reason || 'Nepovolená modifikace pro MYCHAL SMP.')}</span>
                        </div>
                        <button class="btn-disable-single-mod" data-filename="${escapeHtml(m.filename || '')}">Zakázat</button>
                    </div>
                `).join('');

                list.querySelectorAll('.btn-disable-single-mod').forEach(btn => {
                    btn.addEventListener('click', async () => {
                        const fn = btn.dataset.filename;
                        btn.disabled = true;
                        btn.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> Zakazuji...';
                        await window.api.disableIllegalMods(currentConfig.activeProfileId, fn);
                        showToast(`Mód ${fn} byl přejmenován na .disabled`, 'info');
                        await checkWardenProbe();
                        openWardenModal();
                    });
                });
            }
        }

        modal.style.display = 'flex';
    }

    function closeWardenModal() {
        const modal = document.getElementById('wardenModal');
        if (modal) modal.style.display = 'none';
    }

    const btnOpenWardenModal = document.getElementById('btnOpenWardenModal');
    if (btnOpenWardenModal) btnOpenWardenModal.addEventListener('click', () => openWardenModal());

    const btnCloseWardenModal = document.getElementById('btnCloseWardenModal');
    if (btnCloseWardenModal) btnCloseWardenModal.addEventListener('click', () => closeWardenModal());

    const btnIgnoreWardenClose = document.getElementById('btnIgnoreWardenClose');
    if (btnIgnoreWardenClose) btnIgnoreWardenClose.addEventListener('click', () => closeWardenModal());

    const btnLaunchWithoutSmp = document.getElementById('btnLaunchWithoutSmp');
    if (btnLaunchWithoutSmp) {
        btnLaunchWithoutSmp.addEventListener('click', () => {
            if (isRunning) {
                showToast('Hra již běží. Před spuštěním jiné verze nejprve ukonči běžící hru.', 'error');
                return;
            }
            if (isLaunching) {
                showToast('Probíhá spouštění nebo stahování jiné verze.', 'warning');
                return;
            }
            closeWardenModal();
            appendLog('[PROFIL] Spouštím hru bez připojení k serveru MYCHAL SMP (módy povoleny pro singleplayer a jiné servery)...');
            showToast('Spouštím hru bez připojení k SMP – módy povoleny.', 'info');
            const targetProfileId = resolveLaunchProfileId(currentConfig.activeProfileId);
            if (!targetProfileId) {
                showToast('Nejprve vytvoř nebo importuj profil.', 'info');
                openCreateProfileModal();
                return;
            }
            startLaunch(targetProfileId, null);
        });
    }

    const btnCleanIllegalMods = document.getElementById('btnCleanIllegalMods');
    if (btnCleanIllegalMods) {
        btnCleanIllegalMods.addEventListener('click', async () => {
            btnCleanIllegalMods.disabled = true;
            btnCleanIllegalMods.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> Zakazuji módy...</span>';
            try {
                const res = await window.api.disableIllegalMods(currentConfig.activeProfileId, null);
                showToast(`Nepovolené módy (${res.disabledCount}) deaktivovány.`, 'success');
                appendLog(`Zakázáno ${res.disabledCount} nepovolených módů z profilu.`);
                closeWardenModal();
                await checkWardenProbe();
            } catch (e) {
                showToast('Chyba: ' + e.message, 'error');
            } finally {
                btnCleanIllegalMods.disabled = false;
                btnCleanIllegalMods.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--green" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><polyline points="9 12 11 14 15 10"></polyline></svg> Deaktivovat módy</span>';
            }
        });
    }

    // ── Quick Play MYCHAL SMP handled via tracked server cards & handleQuickJoinServer ──
