/**
 * MYCHAL SMP Launcher (SMPClient) — Profiles, Keyarts, Game Launch, Console, Screenshots & Crash Analyzer
 */

    let hasUserManuallySelectedProfile = false;
    let isStopping = false;
    let stoppingAotSaving = false;
    let stoppingProfileId = null;

    function resolveLaunchProfileId(preferredId) {
        const profiles = currentConfig.profiles || [];
        if (profiles.length === 0) return null;

        if (preferredId) {
            const foundPref = profiles.find(p => p.id === preferredId);
            if (foundPref) return foundPref.id;
        }

        // 1. Profil, který právě běží (isRunning)
        const currentRunningId = runningProfileId || currentConfig.activeProfileId;
        if (isRunning && currentRunningId) {
            const runningProf = profiles.find(p => p.id === currentRunningId);
            if (runningProf) return runningProf.id;
        }

        // 2. Profil, který má uživatel vybraný v launcheru (aktivní profil)
        if (hasUserManuallySelectedProfile && currentConfig.activeProfileId) {
            const activeProf = profiles.find(p => p.id === currentConfig.activeProfileId);
            if (activeProf) return activeProf.id;
        }

        // 3. Profil, který uživatel naposledy hrál (s nejnovějším lastPlayed timestampem)
        const playedProfiles = profiles.filter(p => {
            if (isComingSoonProfile(p)) return false;
            const ts = (typeof p.lastPlayed === 'number' && p.lastPlayed > 0) ? p.lastPlayed : (parseInt(p.lastPlayed, 10) || 0);
            return ts > 0;
        });
        if (playedProfiles.length > 0) {
            const mostRecentPlayed = [...playedProfiles].sort((a, b) => {
                const aTs = (typeof a.lastPlayed === 'number' && a.lastPlayed > 0) ? a.lastPlayed : (parseInt(a.lastPlayed, 10) || 0);
                const bTs = (typeof b.lastPlayed === 'number' && b.lastPlayed > 0) ? b.lastPlayed : (parseInt(b.lastPlayed, 10) || 0);
                return bTs - aTs;
            })[0];
            if (mostRecentPlayed) return mostRecentPlayed.id;
        }

        // 4. Defaultní serverový profil MYCHALSMP, pokud existuje
        const foundMychal = profiles.find(p => p.id === 'mychalsmp-fabric' || p.id === 'minecraft-26.3' || p.id === 'mychalsmp-26.3' || p.id === 'mychalsmp-26.2' || p.id === 'mychalsmp');
        if (foundMychal) return foundMychal.id;

        if (currentConfig.activeProfileId) {
            const activeProf = profiles.find(p => p.id === currentConfig.activeProfileId);
            if (activeProf && !isComingSoonProfile(activeProf)) return activeProf.id;
        }

        const firstPlayable = profiles.find(p => !isComingSoonProfile(p));
        return (firstPlayable || profiles[0]).id;
    }

    // Seřadí profily: respektuje uživatelské přetažení (profileOrder), jinak řadí automaticky podle hraní
    function getSortedProfiles() {
        const profiles = currentConfig.profiles || [];
        if (!Array.isArray(profiles) || profiles.length === 0) return [];

        const activeId = currentConfig.activeProfileId;
        const targetRunningId = runningProfileId || (isRunning ? activeId : null);
        const customOrder = Array.isArray(currentConfig.profileOrder) ? currentConfig.profileOrder : [];
        const orderMap = new Map(customOrder.map((id, idx) => [id, idx]));

        const compareFallback = (a, b) => {
            // 1. Profil, který právě běží (isRunning), je VŽDY na 1. místě
            const aRunning = isRunning && targetRunningId && (a.id === targetRunningId);
            const bRunning = isRunning && targetRunningId && (b.id === targetRunningId);
            if (aRunning && !bRunning) return -1;
            if (!aRunning && bRunning) return 1;

            // 2. Čas posledního hraní (lastPlayed timestamp v ms) – nejnovější nahoře
            const aLast = (typeof a.lastPlayed === 'number' && a.lastPlayed > 0) ? a.lastPlayed : (parseInt(a.lastPlayed, 10) || 0);
            const bLast = (typeof b.lastPlayed === 'number' && b.lastPlayed > 0) ? b.lastPlayed : (parseInt(b.lastPlayed, 10) || 0);
            if (aLast !== bLast) {
                return bLast - aLast;
            }

            // 3. Celkový odehraný čas (playtimeSeconds) – profily s více odehraným časem nahoře
            const aPlaytime = Number(a.playtimeSeconds) || 0;
            const bPlaytime = Number(b.playtimeSeconds) || 0;
            if (aPlaytime !== bPlaytime) {
                return bPlaytime - aPlaytime;
            }

            // 3b. Doporučený hlavní serverový profil má přednost před nehraným Coming Soon náhledem
            const aMain = a.id === 'mychalsmp-fabric' || a.id === 'minecraft-26.3';
            const bMain = b.id === 'mychalsmp-fabric' || b.id === 'minecraft-26.3';
            if (aMain && !bMain) return -1;
            if (!aMain && bMain) return 1;

            // 4. Přirozené pořadí verzí sítě: 26.4 -> 26.3 -> 26.2 -> 26.1.2 -> 1.21.11
            const getVersionPriority = (ver) => {
                const v = String(ver || '').toLowerCase();
                if (v.includes('26.4')) return 50;
                if (v.includes('26.3')) return 40;
                if (v.includes('26.2')) return 30;
                if (v.includes('26.1')) return 20;
                if (v.includes('1.21.11') || v.includes('1.21')) return 10;
                return 0;
            };
            const prioDiff = getVersionPriority(b.version) - getVersionPriority(a.version);
            if (prioDiff !== 0) {
                return prioDiff;
            }

            // 5. Stabilní abecední pořadí podle názvu
            return (a.name || '').localeCompare(b.name || '');
        };

        return [...profiles].sort((a, b) => {
            if (orderMap.size > 0) {
                const aHas = orderMap.has(a.id);
                const bHas = orderMap.has(b.id);
                if (aHas && bHas) return orderMap.get(a.id) - orderMap.get(b.id);
                if (!aHas && bHas) return -1;
                if (aHas && !bHas) return 1;
            }
            return compareFallback(a, b);
        });
    }

    // ── Version Key Arts (Background Artworks) ──────────────────────────────
    function resolveKeyartUrl(versionStr) {
        if (!availableKeyartsMap || Object.keys(availableKeyartsMap).length === 0) {
            return 'assets/keyarts/default.jpg';
        }
        if (!versionStr) {
            return availableKeyartsMap['26.2'] || availableKeyartsMap['default'] || null;
        }

        const raw = String(versionStr).toLowerCase().trim();
        // 1. Přímá shoda (např. '1.21.11', '26.3', '26.2', '26.1')
        if (availableKeyartsMap[raw]) {
            return availableKeyartsMap[raw];
        }

        // 2. Extrakce verze (např. 'minecraft-1.21.11' nebo 'Minecraft 26.2')
        const match = raw.match(/\d+(\.\d+)*/);
        if (match) {
            const vNum = match[0];
            if (availableKeyartsMap[vNum]) {
                return availableKeyartsMap[vNum];
            }

            // 3. Fallback na major.minor (např. 26.1.2 -> 26.1)
            const parts = vNum.split('.');
            if (parts.length > 2) {
                const shortV = `${parts[0]}.${parts[1]}`;
                if (availableKeyartsMap[shortV]) {
                    return availableKeyartsMap[shortV];
                }
            }

            // Fallback pro 1.21 rodinu -> 1.21.11
            if (vNum.startsWith('1.21') && availableKeyartsMap['1.21.11']) {
                return availableKeyartsMap['1.21.11'];
            }

            if (parts.length > 1) {
                const majorV = parts[0];
                if (availableKeyartsMap[majorV]) {
                    return availableKeyartsMap[majorV];
                }
                if (majorV === '26' && availableKeyartsMap['26.2']) {
                    return availableKeyartsMap['26.2'];
                }
            }
        }

        // 4. Default fallback
        return availableKeyartsMap['default'] || availableKeyartsMap['26.2'] || null;
    }

    function resolveCardKeyartUrl(versionStr) {
        if (!availableKeyartsMap || Object.keys(availableKeyartsMap).length === 0) {
            return BUNDLED_CARD_KEYARTS['26.2'] || 'assets/keyarts/default.jpg';
        }
        if (!versionStr) {
            return availableKeyartsMap['card-26.2'] || BUNDLED_CARD_KEYARTS['26.2'] || null;
        }

        const raw = String(versionStr).toLowerCase().trim();
        // 1. Přímá shoda (card-26.2, card-26.3, card-1.21.11, card-26.1)
        if (availableKeyartsMap[`card-${raw}`]) return availableKeyartsMap[`card-${raw}`];
        if (BUNDLED_CARD_KEYARTS[raw]) return BUNDLED_CARD_KEYARTS[raw];

        // 2. Extrakce verze z názvu
        const match = raw.match(/\d+(\.\d+)*/);
        if (match) {
            const vNum = match[0];
            if (availableKeyartsMap[`card-${vNum}`]) return availableKeyartsMap[`card-${vNum}`];
            if (BUNDLED_CARD_KEYARTS[vNum]) return BUNDLED_CARD_KEYARTS[vNum];

            // 3. Fallback pro major.minor (např. 26.1.2 -> card-26.1)
            const parts = vNum.split('.');
            if (parts.length > 2) {
                const shortV = `${parts[0]}.${parts[1]}`;
                if (availableKeyartsMap[`card-${shortV}`]) return availableKeyartsMap[`card-${shortV}`];
                if (BUNDLED_CARD_KEYARTS[shortV]) return BUNDLED_CARD_KEYARTS[shortV];
            }

            // Fallback pro 1.21 rodinu
            if (vNum.startsWith('1.21')) {
                if (availableKeyartsMap['card-1.21.11']) return availableKeyartsMap['card-1.21.11'];
                if (BUNDLED_CARD_KEYARTS['1.21.11']) return BUNDLED_CARD_KEYARTS['1.21.11'];
            }

            if (parts.length > 1 && parts[0] === '26') {
                if (availableKeyartsMap['card-26.2']) return availableKeyartsMap['card-26.2'];
                if (BUNDLED_CARD_KEYARTS['26.2']) return BUNDLED_CARD_KEYARTS['26.2'];
            }
        }

        // 4. Fallback na plný keyart
        return resolveKeyartUrl(versionStr);
    }

    let currentHeroKeyartUrl = null;
    let lastActiveProfileIndex = -1;

    function updateHeroKeyart(versionStr, direction = 'auto') {
        const container = document.getElementById('heroKeyartContainer') || document.getElementById('heroKeyartBg')?.parentElement;
        if (!container) return;

        const keyartUrl = resolveKeyartUrl(versionStr);

        // Zjistit aktuální URL pozadí z existující vrstvy pokud ještě není inicializováno
        if (currentHeroKeyartUrl === null) {
            const initialLayer = container.querySelector('.stage-keyart-active') || document.getElementById('heroKeyartBg');
            if (initialLayer && initialLayer.style.backgroundImage) {
                const match = initialLayer.style.backgroundImage.match(/url\(['"]?(.*?)['"]?\)/);
                if (match) currentHeroKeyartUrl = match[1];
            }
        }

        // Stejný keyart a vrstva už je aktivní -> žádná nová animace není potřeba
        if (keyartUrl === currentHeroKeyartUrl && container.querySelector('.stage-keyart-active')) {
            return;
        }

        currentHeroKeyartUrl = keyartUrl;

        // Automatické určení směru posunu (zprava nebo zleva podle pořadí profilů v seznamu)
        let slideDirection = direction;
        if (slideDirection === 'auto') {
            const profiles = currentConfig?.profiles || [];
            const currentIndex = profiles.findIndex(p => p.id === currentConfig?.activeProfileId);
            if (currentIndex !== -1 && lastActiveProfileIndex !== -1) {
                slideDirection = currentIndex >= lastActiveProfileIndex ? 'right' : 'left';
            } else {
                slideDirection = 'right';
            }
            lastActiveProfileIndex = currentIndex;
        }

        const oldLayer = container.querySelector('.stage-keyart-active') || container.querySelector('.stage-keyart-layer, #heroKeyartBg');

        if (!keyartUrl) {
            if (oldLayer) {
                oldLayer.className = `stage-keyart-layer ${slideDirection === 'right' ? 'stage-keyart-leaving-left' : 'stage-keyart-leaving-right'}`;
                setTimeout(() => { try { oldLayer.remove(); } catch (_) { } }, 720);
            }
            return;
        }

        // Vytvoření nové vrstvy s počátečním motion-blur posunem
        const newLayer = document.createElement('div');
        const enterClass = slideDirection === 'right' ? 'stage-keyart-entering-right' : 'stage-keyart-entering-left';
        newLayer.className = `stage-keyart-layer ${enterClass}`;
        newLayer.style.backgroundImage = `url("${keyartUrl}")`;
        container.appendChild(newLayer);

        // Stará vrstva se plynule odsune a rozmaže s motion-blurem
        if (oldLayer) {
            const leaveClass = slideDirection === 'right' ? 'stage-keyart-leaving-left' : 'stage-keyart-leaving-right';
            oldLayer.className = `stage-keyart-layer ${leaveClass}`;
            setTimeout(() => {
                try { oldLayer.remove(); } catch (_) { }
            }, 720);
        }

        // Dva snímky rAF pro bezpečné spuštění CSS transform/filter animace
        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                newLayer.className = 'stage-keyart-layer stage-keyart-active';
            });
        });
    }

    function formatHeroProfileName(profile) {
        if (!profile) return 'Minecraft 26.3';
        const loaderTag = (profile.loader && profile.loader !== 'vanilla') ? ` (${profile.loader})` : '';
        const base = `${profile.name}${loaderTag}`;
        if (isComingSoonProfile(profile) && !String(profile.name || '').toLowerCase().includes('coming soon')) {
            return `${base} · Coming Soon`;
        }
        return base;
    }

    function syncPrimaryActionButtonsForProfile(profile) {
        const isComingSoon = isComingSoonProfile(profile);
        if (sidebarPlayBtn && !isRunning && !isLaunching) {
            if (isComingSoon) {
                sidebarPlayBtn.disabled = true;
                sidebarPlayBtn.classList.add('mc-btn-disabled');
                sidebarPlayBtn.title = 'Minecraft 26.4 zatím není vydaný.';
            } else {
                sidebarPlayBtn.disabled = false;
                sidebarPlayBtn.classList.remove('mc-btn-disabled');
                sidebarPlayBtn.title = profile ? `Hrát (${profile.name})` : 'Hrát';
            }
        }
    }

    // ── Profile List Rendering & Interactive Selection ──────────────────────
    let suppressNextProfileClick = false;

    function bindProfileDragReorder(container) {
        if (!container || container.dataset.dragReorderBound === '1') return;
        container.dataset.dragReorderBound = '1';

        // Zabrání nativnímu drag-ghost obrázku (např. při tažení ikony karty)
        container.addEventListener('dragstart', (ev) => ev.preventDefault());

        container.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            if (e.target.closest('button, a, input, select, textarea, .profile-tool-btn, .spec-upgrade-hint')) return;
            const card = e.target.closest('.profile-row-card');
            if (!card || !container.contains(card)) return;

            const cards = [...container.querySelectorAll('.profile-row-card')];
            if (cards.length < 2) return;

            const startIndex = cards.indexOf(card);
            if (startIndex < 0) return;

            const pointerId = e.pointerId;
            const startX = e.clientX;
            const startY = e.clientY;
            const scrollEl = container.closest('.profiles-tab-scroll-container') || container;

            let isDragging = false;
            let rects = null;
            let gap = 8;
            let draggedHeight = 0;
            let minDy = 0;
            let maxDy = 0;
            let startScrollTop = 0;
            let targetIndex = startIndex;
            let autoScrollRaf = null;
            let latestClientY = startY;
            let prevScrollBehavior = '';

            const applyDragLayout = () => {
                if (!isDragging || !rects) return;
                const scrollDelta = scrollEl ? (scrollEl.scrollTop - startScrollTop) : 0;
                const rawDy = (latestClientY - startY) + scrollDelta;
                const dy = Math.max(minDy, Math.min(maxDy, rawDy));
                card.style.transform = `translate3d(0, ${dy}px, 0) scale(1.008)`;

                let nextTarget = startIndex;
                if (dy < 0) {
                    const draggedTop = rects[startIndex].top + dy;
                    for (let i = startIndex - 1; i >= 0; i--) {
                        if (draggedTop < rects[i].top + rects[i].height * 0.5) nextTarget = i;
                    }
                } else if (dy > 0) {
                    const draggedBottom = rects[startIndex].bottom + dy;
                    for (let i = startIndex + 1; i < rects.length; i++) {
                        if (draggedBottom > rects[i].top + rects[i].height * 0.5) nextTarget = i;
                    }
                }
                targetIndex = nextTarget;

                const shiftAmount = draggedHeight + gap;
                for (let i = 0; i < cards.length; i++) {
                    if (i === startIndex) continue;
                    if (targetIndex < startIndex && i >= targetIndex && i < startIndex) {
                        cards[i].style.transform = `translate3d(0, ${shiftAmount}px, 0)`;
                    } else if (targetIndex > startIndex && i > startIndex && i <= targetIndex) {
                        cards[i].style.transform = `translate3d(0, -${shiftAmount}px, 0)`;
                    } else {
                        cards[i].style.transform = '';
                    }
                }
            };

            const stepAutoScroll = () => {
                if (!isDragging || !scrollEl || scrollEl.scrollHeight <= scrollEl.clientHeight) {
                    autoScrollRaf = null;
                    return;
                }
                const box = scrollEl.getBoundingClientRect();
                const edge = 36;
                let delta = 0;
                if (latestClientY < box.top + edge) {
                    delta = -Math.ceil(((box.top + edge) - latestClientY) / 4);
                } else if (latestClientY > box.bottom - edge) {
                    delta = Math.ceil((latestClientY - (box.bottom - edge)) / 4);
                }
                if (delta !== 0) {
                    const prevTop = scrollEl.scrollTop;
                    scrollEl.scrollTop += delta;
                    if (scrollEl.scrollTop !== prevTop) {
                        applyDragLayout();
                    }
                }
                autoScrollRaf = requestAnimationFrame(stepAutoScroll);
            };

            const onPointerMove = (moveEvt) => {
                if (moveEvt.pointerId !== pointerId) return;
                latestClientY = moveEvt.clientY;
                const dyAbs = Math.abs(moveEvt.clientY - startY);
                const dxAbs = Math.abs(moveEvt.clientX - startX);

                if (!isDragging) {
                    if (dyAbs < 6 && dxAbs < 6) return;
                    if (dxAbs > dyAbs * 1.4 && dyAbs < 8) {
                        cleanup();
                        return;
                    }
                    isDragging = true;
                    rects = cards.map(c => c.getBoundingClientRect());
                    draggedHeight = rects[startIndex].height;
                    gap = cards.length > 1 ? Math.max(0, rects[1].top - rects[0].bottom) : 8;
                    minDy = (rects[0].top - rects[startIndex].top) - 16;
                    maxDy = (rects[rects.length - 1].bottom - rects[startIndex].bottom) + 16;
                    startScrollTop = scrollEl ? scrollEl.scrollTop : 0;
                    if (scrollEl) {
                        prevScrollBehavior = scrollEl.style.scrollBehavior;
                        scrollEl.style.scrollBehavior = 'auto';
                    }
                    try { container.setPointerCapture(pointerId); } catch (_) { }
                    container.classList.add('is-reordering-profiles');
                    card.classList.add('is-dragging');
                    window.getSelection()?.removeAllRanges();
                    autoScrollRaf = requestAnimationFrame(stepAutoScroll);
                }

                moveEvt.preventDefault();
                applyDragLayout();
            };

            const cleanup = () => {
                window.removeEventListener('pointermove', onPointerMove);
                window.removeEventListener('pointerup', onPointerUp);
                window.removeEventListener('pointercancel', onPointerUp);
                if (autoScrollRaf) {
                    cancelAnimationFrame(autoScrollRaf);
                    autoScrollRaf = null;
                }
                if (isDragging) {
                    try { container.releasePointerCapture(pointerId); } catch (_) { }
                    if (scrollEl) scrollEl.style.scrollBehavior = prevScrollBehavior;
                    container.classList.remove('is-reordering-profiles');
                    card.classList.remove('is-dragging');
                    cards.forEach(c => { c.style.transform = ''; });
                }
            };

            const onPointerUp = (upEvt) => {
                if (upEvt.pointerId !== pointerId) return;
                const wasDragging = isDragging;
                const finalIndex = targetIndex;
                cleanup();

                if (!wasDragging) return;
                suppressNextProfileClick = true;
                setTimeout(() => { suppressNextProfileClick = false; }, 100);

                if (finalIndex !== startIndex) {
                    const newOrder = cards.map(c => c.dataset.profileId).filter(Boolean);
                    const [movedId] = newOrder.splice(startIndex, 1);
                    if (movedId) {
                        newOrder.splice(finalIndex, 0, movedId);
                        currentConfig.profileOrder = newOrder;
                        try {
                            window.api.saveConfig({ profileOrder: newOrder });
                        } catch (_) { }
                        renderProfilesList();
                    }
                }
            };

            window.addEventListener('pointermove', onPointerMove);
            window.addEventListener('pointerup', onPointerUp);
            window.addEventListener('pointercancel', onPointerUp);
        });
    }

    function renderProfilesList() {
        const list = document.getElementById('profileCardsList');
        const tabList = document.getElementById('profilesTabCardsList');
        if (!list && !tabList) return;

        const profiles = currentConfig.profiles || [];
        const activeId = resolveLaunchProfileId();
        currentConfig.activeProfileId = activeId;

        const activeProfile = activeId ? profiles.find(p => p.id === activeId) : null;
        const heroActiveProfileEl = document.getElementById('heroActiveProfileName');
        if (heroActiveProfileEl) {
            heroActiveProfileEl.textContent = activeProfile ? formatHeroProfileName(activeProfile) : 'Žádný profil';
        }
        syncPrimaryActionButtonsForProfile(activeProfile);
        if (sideConsoleStatus && !isRunning && !isLaunching) {
            if (!activeProfile) {
                sideConsoleStatus.textContent = 'Nejprve vytvoř nebo importuj profil.';
            } else if (isComingSoonProfile(activeProfile)) {
                sideConsoleStatus.textContent = `Minecraft ${activeProfile.version} zatím není vydaný.`;
            } else {
                const activeInst = Array.isArray(installedVersions) && installedVersions.includes(activeProfile.version);
                sideConsoleStatus.textContent = activeInst
                    ? 'Klient je připraven ke spuštění.'
                    : `Verze ${activeProfile.version} není nainstalována.`;
            }
        }

        updateHeroKeyart(activeProfile ? activeProfile.version : (currentConfig.version || '26.4.1'));

        const totalSec = profiles.reduce((acc, p) => acc + (p.playtimeSeconds || 0), 0);
        const heroPlaytimeEl = document.getElementById('heroTotalPlaytimeVal');
        if (heroPlaytimeEl) {
            heroPlaytimeEl.textContent = totalSec > 0 ? formatPlaytime(totalSec) : 'Zatím nehráno';
        }

        if (profiles.length === 0) {
            const buildEmptyStateHtml = (useIds) => `
                <div class="profiles-empty-state">
                    <div class="profiles-empty-icon" aria-hidden="true">
                        <svg class="ui-icon-svg ui-icon-svg--xl ui-icon-svg--blue" viewBox="0 0 24 24">
                            <polygon points="12 2 2 7 12 12 22 7 12 2"></polygon>
                            <polyline points="2 17 12 22 22 17"></polyline>
                            <polyline points="2 12 12 17 22 12"></polyline>
                        </svg>
                    </div>
                    <h3 class="profiles-empty-title">Zatím nemáš žádný profil</h3>
                    <p class="profiles-empty-desc">Vytvoř si první profil nebo importuj existující instalaci.</p>
                    <div class="profiles-empty-actions">
                        <button type="button" class="mc-btn mc-btn-primary" ${useIds ? 'id="btnEmptyCreateProfile"' : 'data-empty-action="create"'}>
                            <svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24">
                                <line x1="12" y1="5" x2="12" y2="19"></line>
                                <line x1="5" y1="12" x2="19" y2="12"></line>
                            </svg>
                            <span>Vytvořit profil</span>
                        </button>
                        <button type="button" class="mc-btn mc-btn-secondary" ${useIds ? 'id="btnEmptyImportProfile"' : 'data-empty-action="import"'}>
                            <svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24">
                                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                                <polyline points="7 10 12 15 17 10"></polyline>
                                <line x1="12" y1="15" x2="12" y2="3"></line>
                            </svg>
                            <span>Importovat profil</span>
                        </button>
                    </div>
                </div>
            `;

            if (list) {
                list.innerHTML = buildEmptyStateHtml(true);
                const btnEmptyCreate = document.getElementById('btnEmptyCreateProfile');
                if (btnEmptyCreate) {
                    btnEmptyCreate.addEventListener('click', () => {
                        if (typeof openCreateProfileModal === 'function') openCreateProfileModal();
                    });
                }
                const btnEmptyImport = document.getElementById('btnEmptyImportProfile');
                if (btnEmptyImport) {
                    btnEmptyImport.addEventListener('click', () => {
                        if (typeof openImportProfileModal === 'function') openImportProfileModal();
                    });
                }
            }
            if (tabList) {
                tabList.innerHTML = buildEmptyStateHtml(false);
                tabList.querySelector('[data-empty-action="create"]')?.addEventListener('click', () => {
                    if (typeof openCreateProfileModal === 'function') openCreateProfileModal();
                });
                tabList.querySelector('[data-empty-action="import"]')?.addEventListener('click', () => {
                    if (typeof openImportProfileModal === 'function') openImportProfileModal();
                });
            }
            ensureVerzeDrawerOpen();
            return;
        }

        const sortedProfiles = getSortedProfiles();

        // Zajistíme striktní unikátnost: v launcheru může být přesně JEDNA "nejhranější" verze (Iron Golem)
        // a přesně JEDNA "nejnovější" verze (Tráva). Všechny ostatní verze jsou klasické/starší (Hlína).
        let singleMostPlayedId = null;
        const playedProfiles = sortedProfiles.filter(p => (typeof p.playtimeSeconds === 'number' && p.playtimeSeconds > 0));
        if (playedProfiles.length > 0) {
            const topPlayed = [...playedProfiles].sort((a, b) => (b.playtimeSeconds || 0) - (a.playtimeSeconds || 0))[0];
            singleMostPlayedId = topPlayed ? topPlayed.id : null;
        } else {
            const mychalProf = sortedProfiles.find(p => p.id === 'minecraft-26.3' || p.id === 'mychalsmp-26.3' || p.id === 'mychalsmp-26.2' || p.id === 'mychalsmp' || (p.name && p.name.toUpperCase().includes('MYCHALSMP')));
            singleMostPlayedId = mychalProf ? mychalProf.id : (activeId || (sortedProfiles[0] ? sortedProfiles[0].id : null));
        }

        let singleNewestId = null;
        const newestProf = sortedProfiles.find(p => {
            const ver = (p.version || '');
            const icon = (p.icon || '').toLowerCase();
            return icon === 'latest' || icon === 'newest' || ver.startsWith('26.3') || (p.id && p.id.includes('26.3'));
        });
        if (newestProf && newestProf.id !== singleMostPlayedId) {
            singleNewestId = newestProf.id;
        }

        const resolveProfile3DIcon = (profile) => {
            if (!profile) return { type: 'png', src: 'assets/icons/old.png' };

            if (profile.icon) {
                switch (profile.icon) {
                    case 'sword':
                    case 'upgrade':
                        return { type: 'png', src: 'assets/icons/mostplayed.png' };
                    case 'latest':
                    case 'rocket':
                        return { type: 'png', src: 'assets/icons/newest.png' };
                    case 'old':
                    case 'shield':
                        return { type: 'png', src: 'assets/icons/old.png' };
                    default:
                        break;
                }
            }

            // Fallback if profile.icon is unset:
            // 1. Unikátní nejhranější profil (Iron Golem hlava)
            if (profile.id === singleMostPlayedId) {
                return { type: 'png', src: 'assets/icons/mostplayed.png' };
            }

            // 2. Unikátní nejnovější verze (Tráva)
            if (profile.id === singleNewestId) {
                return { type: 'png', src: 'assets/icons/newest.png' };
            }

            // 3. Všechny ostatní verze (Hlína)
            return { type: 'png', src: 'assets/icons/old.png' };
        };
        lastResolveProfileIcon = resolveProfile3DIcon;

        const LAUNCH_MORPH_GLYPHS_HTML = `
            <span class="launch-morph-stage" aria-hidden="true">
                <svg class="morph-glyph morph-glyph-play" viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M6 4.75a1.25 1.25 0 0 1 1.88-1.08l12.25 7.25a1.25 1.25 0 0 1 0 2.16L7.88 20.33A1.25 1.25 0 0 1 6 19.25V4.75z"></path></svg>
                <svg class="morph-glyph morph-glyph-download" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
                <svg class="morph-glyph morph-glyph-launch" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle class="morph-orbit-track" cx="12" cy="12" r="8.5"></circle><circle class="morph-orbit-arc" cx="12" cy="12" r="8.5"></circle></svg>
                <svg class="morph-glyph morph-glyph-stop" viewBox="0 0 24 24" fill="currentColor" stroke="none"><rect x="4.5" y="4.5" width="15" height="15" rx="3.2"></rect></svg>
                <svg class="morph-glyph morph-glyph-soon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15.5 14"></polyline></svg>
            </span>
        `;

        const computeLaunchButtonMeta = (p, isComingSoon, isInst) => {
            const isThisRunning = !isComingSoon && isRunning && runningProfileId && (p.id === runningProfileId);
            const isThisStopping = !isComingSoon && isStopping && (stoppingProfileId ? p.id === stoppingProfileId : p.id === runningProfileId);
            const isThisLaunching = !isComingSoon && isLaunching && launchingProfileId && (p.id === launchingProfileId);
            const isBlocked = !isComingSoon && (isRunning || isLaunching || isStopping) && !isThisRunning && !isThisStopping && !isThisLaunching;

            let morphState = isInst ? 'play' : 'download';
            let btnClass = 'mc-btn btn-launch-profile';
            let disabled = false;
            let title = isInst ? 'Hrát' : 'Stáhnout';
            let ariaLabel = title;

            if (isComingSoon) {
                morphState = 'soon';
                btnClass += ' is-coming-soon-btn mc-btn-disabled';
                disabled = true;
                title = 'Minecraft 26.4 zatím není vydaný.';
                ariaLabel = 'Coming Soon';
            } else if (isThisStopping) {
                morphState = 'saving';
                btnClass += ' is-saving-btn';
                title = 'Ukládám…';
                ariaLabel = 'Ukládám';
            } else if (isThisRunning) {
                morphState = 'running';
                btnClass += ' mc-btn-red btn-stop-running';
                title = 'Ukončit hru';
                ariaLabel = 'Ukončit hru';
            } else if (isThisLaunching) {
                morphState = 'launching';
                btnClass += ' mc-btn-primary is-launching-btn';
                disabled = true;
                title = 'Probíhá spouštění / stahování hry...';
                ariaLabel = 'Spouštím';
            } else if (isBlocked) {
                morphState = isInst ? 'blocked' : 'blocked-download';
                btnClass += ' mc-btn-primary mc-btn-disabled';
                disabled = true;
                title = isRunning || isStopping
                    ? 'Hra již běží. Před spuštěním nebo stažením jiné verze nejprve ukonči běžící instanci.'
                    : 'Probíhá spouštění nebo stahování jiné verze. Počkej prosím na dokončení.';
                ariaLabel = isInst ? 'Hrát' : 'Stáhnout';
            } else {
                btnClass += ' mc-btn-primary';
            }

            return { isThisRunning, isThisStopping, isThisLaunching, morphState, btnClass, disabled, title, ariaLabel };
        };

        const computeProfileCardSig = (p, isProfilesTab, isComingSoon, isInst, canUpgrade, playtimeStr, lastPlayedStr) => {
            return [
                p.id,
                p.name || '',
                p.version || '',
                p.loader || '',
                p.ramMax || currentConfig.ramMax || 4,
                p.icon || '',
                p.iconUrl || '',
                p.keyart || '',
                isProfilesTab ? '1' : '0',
                isComingSoon ? '1' : '0',
                isInst ? '1' : '0',
                canUpgrade ? '1' : '0',
                isProfilesTab ? playtimeStr : '',
                isProfilesTab ? (lastPlayedStr || '') : ''
            ].join('|');
        };

        const buildCardsHtml = (isProfilesTab) => sortedProfiles.map(p => {
            const isActive = p.id === activeId;
            const pKeyart = resolveCardKeyartUrl(p.keyart || p.version);
            const keyartBgStyle = pKeyart ? `background-image: url('${escapeHtml(pKeyart)}');` : '';
            const iconDesc = resolveProfile3DIcon(p);
            const iconHtml = p.iconUrl
                ? `<div class="profile-icon-box"><img src="${escapeHtml(p.iconUrl)}" class="profile-3d-float-icon profile-modpack-thumb" onerror="this.src='assets/icons/newest.png';this.classList.remove('profile-modpack-thumb');" alt="${escapeHtml(p.name || '')}" draggable="false" /></div>`
                : ((iconDesc && iconDesc.type === 'svg')
                    ? `<div class="profile-icon-box">${iconDesc.svg}</div>`
                    : `<div class="profile-icon-box"><img src="${escapeHtml((iconDesc && iconDesc.src) || 'assets/icons/old.png')}" class="profile-3d-float-icon" alt="${escapeHtml(p.name || '')}" draggable="false" /></div>`);

            const isComingSoon = isComingSoonProfile(p);
            const loaderTag = (p.loader && p.loader !== 'vanilla') ? `${p.loader.charAt(0).toUpperCase() + p.loader.slice(1)}` : 'Vanilla';
            const playtimeStr = (p.playtimeSeconds && p.playtimeSeconds > 0) ? formatPlaytime(p.playtimeSeconds) : 'Zatím nehráno';
            const lastPlayedStr = p.lastPlayed ? formatLastPlayed(p.lastPlayed) : null;
            const pVerStr = String(p.version || '');
            const canUpgrade = !isComingSoon && pVerStr && !pVerStr.startsWith('26.4.1');

            const isInst = !isComingSoon && Array.isArray(installedVersions) && installedVersions.includes(p.version);
            const meta = computeLaunchButtonMeta(p, isComingSoon, isInst);
            const savingLabel = 'Ukládám…';

            const specBarHtml = isProfilesTab ? `
                <div class="profile-spec-bar">
                    <span class="spec-item spec-loader">${escapeHtml(loaderTag)}</span>
                    <span class="spec-divider"></span>
                    <span class="spec-item spec-version">v${escapeHtml(p.version || '26.3')}</span>
                    ${isComingSoon ? '<span class="spec-divider"></span><span class="spec-item spec-coming-soon">Coming Soon</span>' : `
                    <span class="spec-divider"></span>
                    <span class="spec-item spec-ram">${p.ramMax || currentConfig.ramMax || 4} GB RAM</span>
                    <span class="spec-divider"></span>
                    <span class="spec-item spec-playtime">${escapeHtml(playtimeStr)}</span>
                    ${lastPlayedStr ? `<span class="spec-divider"></span><span class="spec-item spec-last">${escapeHtml(lastPlayedStr)}</span>` : ''}
                    ${canUpgrade ? `<span class="spec-divider"></span><span class="spec-item spec-upgrade-hint" data-upgrade-pid="${escapeHtml(p.id)}">Upgrade → 26.4.1</span>` : ''}`}
                    <span class="spec-divider spec-saving-divider" aria-hidden="true"></span>
                    <span class="spec-item spec-saving-status" aria-live="polite">${meta.isThisStopping ? escapeHtml(savingLabel) : ''}</span>
                </div>
            ` : `
                <div class="profile-spec-bar">
                    <span class="spec-item spec-loader">${escapeHtml(loaderTag)}</span>
                    <span class="spec-divider"></span>
                    <span class="spec-item spec-version">v${escapeHtml(p.version || '26.3')}</span>
                    ${isComingSoon ? '<span class="spec-divider"></span><span class="spec-item spec-coming-soon">Coming Soon</span>' : ''}
                    <span class="spec-divider spec-saving-divider" aria-hidden="true"></span>
                    <span class="spec-item spec-saving-status" aria-live="polite">${meta.isThisStopping ? escapeHtml(savingLabel) : ''}</span>
                </div>
            `;

            const launchBtnAttrs = `data-profile-id="${escapeHtml(p.id)}" data-morph-state="${meta.morphState}"${meta.disabled ? ' disabled' : ''} title="${escapeHtml(meta.title)}" aria-label="${escapeHtml(meta.ariaLabel)}"`;
            const cardSig = computeProfileCardSig(p, isProfilesTab, isComingSoon, isInst, canUpgrade, playtimeStr, lastPlayedStr);

            const actionsHtml = isProfilesTab ? `
                <div class="profile-actions">
                    <button class="profile-tool-btn btn-profile-quick-folder" data-profile-id="${escapeHtml(p.id)}" title="Otevřít složku profilu">
                        <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
                    </button>
                    <button class="profile-tool-btn btn-profile-duplicate" data-profile-id="${escapeHtml(p.id)}" title="Duplikovat profil">
                        <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                    </button>
                    <button class="profile-tool-btn btn-profile-settings" data-profile-id="${escapeHtml(p.id)}" title="Nastavení profilu">
                        <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
                    </button>
                    <button class="${meta.btnClass}" ${launchBtnAttrs}>
                        ${LAUNCH_MORPH_GLYPHS_HTML}
                    </button>
                </div>
            ` : `
                <div class="profile-actions">
                    ${!isComingSoon ? `<button class="profile-tool-btn btn-profile-settings btn-play-row-settings" data-profile-id="${escapeHtml(p.id)}" title="Správa profilu (nebo dvojklik na kartu)" aria-label="Správa profilu">
                        <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
                    </button>` : ''}
                    <button class="${meta.btnClass}" ${launchBtnAttrs}>
                        ${LAUNCH_MORPH_GLYPHS_HTML}
                    </button>
                </div>
            `;

            const dragHandleHtml = sortedProfiles.length > 1
                ? '<span class="profile-drag-handle" title="Změnit pořadí" aria-hidden="true"><svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor"><circle cx="2.5" cy="3" r="1.2"></circle><circle cx="7.5" cy="3" r="1.2"></circle><circle cx="2.5" cy="8" r="1.2"></circle><circle cx="7.5" cy="8" r="1.2"></circle><circle cx="2.5" cy="13" r="1.2"></circle><circle cx="7.5" cy="13" r="1.2"></circle></svg></span>'
                : '';

            const stateClasses = [
                isActive ? 'active-profile' : '',
                isComingSoon ? 'is-coming-soon' : '',
                meta.isThisLaunching ? 'is-launching-profile' : '',
                meta.isThisRunning && !meta.isThisStopping ? 'is-running-profile' : '',
                meta.isThisStopping ? 'is-saving-profile' : ''
            ].filter(Boolean).join(' ');

            return `
                <div class="profile-row-card ${stateClasses}" data-profile-id="${escapeHtml(p.id)}" data-card-sig="${escapeHtml(cardSig)}">
                    ${pKeyart ? `<div class="profile-card-keyart-bg" style="${keyartBgStyle}"></div><div class="profile-card-keyart-overlay"></div>` : ''}
                    ${dragHandleHtml}
                    ${iconHtml}
                    <div class="profile-details">
                        <div class="profile-title-line">
                            <span class="p-name">${escapeHtml(p.name)}</span>
                        </div>
                        <div class="profile-meta-line">${specBarHtml}</div>
                    </div>
                    <div class="profile-card-right">
                        ${actionsHtml}
                    </div>
                </div>
            `;
        }).join('');

        function attachProfileEvents(container, isProfilesTab) {
            if (!container) return;

            // Patch in place when card order & static metadata match so Play→Launching→Stop morph transitions animate smoothly
            const existingCards = Array.from(container.querySelectorAll(':scope > .profile-row-card'));
            const canPatchInPlace = existingCards.length === sortedProfiles.length && existingCards.every((el, idx) => {
                const p = sortedProfiles[idx];
                const isComingSoon = isComingSoonProfile(p);
                const isInst = !isComingSoon && Array.isArray(installedVersions) && installedVersions.includes(p.version);
                const playtimeStr = (p.playtimeSeconds && p.playtimeSeconds > 0) ? formatPlaytime(p.playtimeSeconds) : 'Zatím nehráno';
                const lastPlayedStr = p.lastPlayed ? formatLastPlayed(p.lastPlayed) : null;
                const pVerStr = String(p.version || '');
                const canUpgrade = !isComingSoon && pVerStr && !pVerStr.startsWith('26.4.1');
                const expectedSig = computeProfileCardSig(p, isProfilesTab, isComingSoon, isInst, canUpgrade, playtimeStr, lastPlayedStr);
                return el.dataset.profileId === p.id && el.dataset.cardSig === expectedSig && !!el.querySelector('.btn-launch-profile .launch-morph-stage');
            });

            if (canPatchInPlace) {
                sortedProfiles.forEach((p, idx) => {
                    const card = existingCards[idx];
                    const isComingSoon = isComingSoonProfile(p);
                    const isInst = !isComingSoon && Array.isArray(installedVersions) && installedVersions.includes(p.version);
                    const meta = computeLaunchButtonMeta(p, isComingSoon, isInst);

                    card.classList.toggle('active-profile', p.id === activeId);
                    card.classList.toggle('is-launching-profile', meta.isThisLaunching);
                    card.classList.toggle('is-running-profile', meta.isThisRunning && !meta.isThisStopping);
                    card.classList.toggle('is-saving-profile', meta.isThisStopping);
                    const savingSlot = card.querySelector('.spec-saving-status');
                    if (savingSlot) {
                        savingSlot.textContent = meta.isThisStopping ? 'Ukládám…' : '';
                    }
                    if (isProfilesTab) {
                        card.classList.toggle('is-inspected', Boolean(inspectedProfileId && p.id === inspectedProfileId));
                    }

                    const btn = card.querySelector('.btn-launch-profile');
                    if (btn) {
                        btn.className = meta.btnClass;
                        btn.disabled = meta.disabled;
                        btn.title = meta.title;
                        btn.setAttribute('aria-label', meta.ariaLabel);
                        btn.dataset.morphState = meta.morphState;
                    }
                });
                return;
            }

            container.innerHTML = buildCardsHtml(isProfilesTab);
            bindProfileDragReorder(container);

            // Bind card click for selection + side drawer on Verze tab + double-click for settings
            container.querySelectorAll('.profile-row-card').forEach(card => {
                if (isProfilesTab && inspectedProfileId && card.dataset.profileId === inspectedProfileId) {
                    card.classList.add('is-inspected');
                }
                card.addEventListener('click', (e) => {
                    if (suppressNextProfileClick) return;
                    if (e.target.closest('button, .profile-tool-btn, .spec-upgrade-hint')) return;
                    const pid = card.dataset.profileId;
                    if (isProfilesTab) {
                        if (!(isRunning && runningProfileId && pid !== runningProfileId)) {
                            selectActiveProfile(pid);
                        }
                        openProfileSideDrawer(pid);
                        return;
                    }
                    if (isRunning && runningProfileId && pid !== runningProfileId) {
                        showToast('Hra již běží. Před výběrem jiného profilu nejprve ukonči běžící hru.', 'info');
                        return;
                    }
                    selectActiveProfile(pid);
                });
                card.addEventListener('dblclick', (e) => {
                    if (e.target.closest('button, .profile-tool-btn, .spec-upgrade-hint')) return;
                    const pid = card.dataset.profileId;
                    const prof = (currentConfig.profiles || []).find(p => p.id === pid);
                    if (isComingSoonProfile(prof)) return;
                    if (typeof openProfileSettingsModal === 'function') {
                        openProfileSettingsModal(pid);
                    }
                });
            });

            // Bind Play buttons
            container.querySelectorAll('.btn-launch-profile').forEach(btn => {
                btn.addEventListener('pointerenter', () => {
                    const pid = btn.dataset.profileId;
                    const prof = (currentConfig.profiles || []).find(p => p.id === pid);
                    if (!btn.disabled && !isComingSoonProfile(prof) && typeof prewarmLaunchEnvironment === 'function') {
                        prewarmLaunchEnvironment(pid);
                    }
                }, { passive: true });
                btn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    const pid = btn.dataset.profileId;
                    const prof = (currentConfig.profiles || []).find(p => p.id === pid);
                    if (isComingSoonProfile(prof)) {
                        showToast('Minecraft 26.4 zatím není vydaný.', 'info');
                        return;
                    }
                    if (btn.disabled) return;
                    const isThisStopping = isStopping && (stoppingProfileId ? pid === stoppingProfileId : pid === runningProfileId);
                    const isThisRunning = isRunning && (runningProfileId ? pid === runningProfileId : pid === currentConfig.activeProfileId);
                    if (isThisStopping) {
                        const killConfirmed = await showConfirmModal({
                            title: 'Ukončit hned?',
                            message: 'Ukládání ještě nedoběhlo. Opravdu chceš proces okamžitě ukončit?',
                            confirmText: 'Ukončit',
                            danger: true
                        });
                        if (killConfirmed) {
                            markUserRequestedStop();
                            try {
                                await window.api.killGame();
                            } catch (err) { }
                            resetPlayState();
                        }
                        return;
                    }
                    if (isThisRunning) {
                        const killConfirmed = await showConfirmModal({
                            title: 'Ukončit hru?',
                            message: 'Chceš ukončit běžící Minecraft proces?',
                            confirmText: 'Ukončit hru',
                            danger: true
                        });
                        if (killConfirmed) {
                            markUserRequestedStop();
                            try {
                                await window.api.killGame();
                            } catch (err) { }
                            resetPlayState();
                        }
                        return;
                    }
                    if (isRunning) {
                        showToast('Hra již běží. Před spuštěním nebo stažením jiné verze nejprve ukonči běžící hru.', 'error');
                        return;
                    }
                    if (isLaunching) {
                        showToast('Probíhá stahování nebo spouštění jiné verze. Počkej prosím na dokončení.', 'warning');
                        return;
                    }
                    try {
                        selectActiveProfile(pid);
                        await startLaunch(pid, null);
                    } catch (launchErr) {
                        console.error('[LAUNCH ERROR]', launchErr);
                        showToast('Nepodařilo se spustit hru.', 'error');
                    }
                });
            });

            // Quick folder button
            container.querySelectorAll('.btn-profile-quick-folder').forEach(btn => {
                btn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    const pid = btn.dataset.profileId;
                    await window.api.openProfileFolder(pid, '');
                });
            });

            // Duplicate button
            container.querySelectorAll('.btn-profile-duplicate').forEach(btn => {
                btn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    if (typeof isDuplicatingProfile !== 'undefined' && isDuplicatingProfile) return;
                    const pid = btn.dataset.profileId;
                    await executeProfileDuplicate(pid);
                });
            });

            // Upgrade hint click
            container.querySelectorAll('.spec-upgrade-hint').forEach(el => {
                el.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const pid = el.dataset.upgradePid;
                    if (typeof openUpgradeModal === 'function') {
                        openUpgradeModal(pid);
                    }
                });
            });

            // Bind Settings buttons (Gear icon) to open Profile Settings Modal
            container.querySelectorAll('.btn-profile-settings').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const pid = btn.dataset.profileId;
                    openProfileSettingsModal(pid);
                });
            });

            // Bind Delete buttons (Trash icon) to remove and uninstall profile
            container.querySelectorAll('.btn-profile-delete').forEach(btn => {
                btn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    if (btn.disabled || isRunning || isLaunching) {
                        showToast(isRunning ? 'Nelze mazat profily během běhu hry.' : 'Nelze mazat profily během stahování / spouštění.', 'warning');
                        return;
                    }
                    const pid = btn.dataset.profileId;
                    const p = (currentConfig.profiles || []).find(x => x.id === pid);
                    const pName = p ? p.name : pid;
                    if ((currentConfig.profiles || []).length <= 1) {
                        showToast('V launcheru musí zůstat alespoň jeden profil.', 'warning');
                        return;
                    }
                    const isConfirmed = await showConfirmModal({
                        title: 'Smazat profil?',
                        message: `Opravdu chceš odebrat a odinstalovat profil "${pName}"?`,
                        detail: 'Tato akce profil odstraní a odinstaluje soubory verze, které nepoužívá žádný jiný profil.',
                        confirmText: 'Smazat profil',
                        danger: true
                    });
                    if (!isConfirmed) return;

                    btn.disabled = true;
                    try {
                        const res = await window.api.deleteProfile(pid);
                        if (res && res.success) {
                            showToast(`Profil "${pName}" byl odebrán a odinstalován.`, 'success');
                            await loadConfiguration();
                            renderProfilesList();
                        } else {
                            showToast(res?.error || 'Profil se nepodařilo odebrat.', 'error');
                        }
                    } catch (err) {
                        showToast('Chyba: ' + err.message, 'error');
                    } finally {
                        btn.disabled = false;
                    }
                });
            });
        }

        if (list) attachProfileEvents(list, false);
        if (tabList) attachProfileEvents(tabList, true);

        ensureVerzeDrawerOpen();
    }

    // ── Profile Inspector Side Card (Verze tab — always open) ───────────────
    let inspectedProfileId = null;
    let lastResolveProfileIcon = null;
    let profileDrawerEventsBound = false;
    let profileDrawerSwitchTimer = null;
    let profileDrawerSaveTimer = null;

    function resolveInspectedProfileId() {
        const profiles = Array.isArray(currentConfig?.profiles) ? currentConfig.profiles : [];
        if (profiles.length === 0) return null;

        // 1. Currently running profile (when isRunning)
        if (isRunning) {
            const runningId = runningProfileId || currentConfig?.activeProfileId;
            if (runningId && profiles.some(p => p.id === runningId)) {
                return runningId;
            }
        }

        // 2. Current inspectedProfileId if it still exists
        if (inspectedProfileId && profiles.some(p => p.id === inspectedProfileId)) {
            return inspectedProfileId;
        }

        // 3. Active / selected profile in config
        const activeCandidate = currentConfig?.activeProfileId || currentConfig?.selectedProfile;
        if (activeCandidate && profiles.some(p => p.id === activeCandidate)) {
            return activeCandidate;
        }

        // 4. First profile in the displayed/sorted list
        const sorted = getSortedProfiles();
        return (sorted[0] || profiles[0])?.id || null;
    }

    function syncInspectedCardHighlight(profileId) {
        const tabList = document.getElementById('profilesTabCardsList');
        if (!tabList) return;
        tabList.querySelectorAll('.profile-row-card').forEach(card => {
            card.classList.toggle('is-inspected', Boolean(profileId) && card.dataset.profileId === profileId);
        });
    }

    function flashDrawerSaveState(text = 'Uloženo') {
        const el = document.getElementById('drawerSaveState');
        if (!el) return;
        if (profileDrawerSaveTimer) clearTimeout(profileDrawerSaveTimer);
        el.textContent = text;
        el.classList.add('is-visible');
        profileDrawerSaveTimer = setTimeout(() => {
            el.classList.remove('is-visible');
        }, 1600);
    }

    function populateProfileSideDrawer(profileId) {
        const profiles = currentConfig.profiles || [];
        const p = profiles.find(x => x.id === profileId);
        if (!p) return false;

        const coverImg = document.getElementById('profileDrawerCoverImg');
        const iconEl = document.getElementById('profileDrawerIcon');
        const titleEl = document.getElementById('profileDrawerTitle');
        const subEl = document.getElementById('profileDrawerSubtitle');
        const specVersion = document.getElementById('drawerSpecVersion');
        const specLoader = document.getElementById('drawerSpecLoader');
        const specPlaytime = document.getElementById('drawerSpecPlaytime');
        const specLast = document.getElementById('drawerSpecLastPlayed');
        const editName = document.getElementById('drawerEditNameInput');
        const editRamSlider = document.getElementById('drawerEditRamSlider');
        const editRamBadge = document.getElementById('drawerEditRamBadge');
        const editJvm = document.getElementById('drawerEditJvmInput');
        const saveState = document.getElementById('drawerSaveState');
        const btnLaunch = document.getElementById('btnDrawerLaunch');
        const btnUpgrade = document.getElementById('btnDrawerUpgrade');
        const upgradeMeta = document.getElementById('drawerUpgradeMeta');
        const btnDelete = document.getElementById('btnDrawerDelete');
        const footer = btnDelete ? btnDelete.closest('.profile-drawer-footer') : null;

        const isComingSoon = isComingSoonProfile(p);
        const loaderTag = (p.loader && p.loader !== 'vanilla')
            ? `${p.loader.charAt(0).toUpperCase() + p.loader.slice(1)}`
            : 'Vanilla';
        const pVerStr = String(p.version || '26.3');
        const pKeyart = resolveCardKeyartUrl(p.keyart || p.version);
        const pRam = p.ramMax || currentConfig.ramMax || 4;

        if (coverImg) {
            coverImg.style.backgroundImage = pKeyart ? `url('${pKeyart}')` : 'none';
            coverImg.style.opacity = pKeyart ? '' : '0';
        }
        if (iconEl) {
            if (p.iconUrl) {
                iconEl.innerHTML = `<img src="${escapeHtml(p.iconUrl)}" class="profile-modpack-thumb" onerror="this.src='assets/icons/newest.png';this.classList.remove('profile-modpack-thumb');" alt="${escapeHtml(p.name || '')}" draggable="false" />`;
            } else {
                const desc = typeof lastResolveProfileIcon === 'function' ? lastResolveProfileIcon(p) : { type: 'png', src: 'assets/icons/old.png' };
                iconEl.innerHTML = `<img src="${escapeHtml((desc && desc.src) || 'assets/icons/old.png')}" alt="${escapeHtml(p.name || '')}" draggable="false" />`;
            }
        }
        if (titleEl) titleEl.textContent = p.name || p.id;
        if (subEl) subEl.textContent = `${loaderTag} · v${pVerStr}`;
        if (specVersion) specVersion.textContent = `v${pVerStr}`;
        if (specLoader) specLoader.textContent = loaderTag;
        if (specPlaytime) specPlaytime.textContent = (p.playtimeSeconds && p.playtimeSeconds > 0) ? formatPlaytime(p.playtimeSeconds) : 'Zatím nehráno';
        if (specLast) specLast.textContent = p.lastPlayed ? formatLastPlayed(p.lastPlayed) : '—';

        if (editName && document.activeElement !== editName) {
            editName.value = p.name || '';
        }
        if (editRamSlider) {
            const globalMax = parseInt(document.getElementById('ramSlider')?.max || '16', 10);
            if (!Number.isNaN(globalMax) && globalMax >= 2) editRamSlider.max = String(globalMax);
            editRamSlider.value = String(pRam);
            if (typeof updateSliderVisuals === 'function') {
                updateSliderVisuals(editRamSlider, null, true);
            }
        }
        if (editRamBadge) editRamBadge.textContent = `${pRam} GB`;
        if (editJvm && document.activeElement !== editJvm) {
            editJvm.value = p.jvmArgs || p.customJvmArgs || '';
        }
        if (saveState) saveState.classList.remove('is-visible');

        if (btnLaunch) {
            const isThisRunning = !isComingSoon && isRunning && runningProfileId && (p.id === runningProfileId);
            const isThisLaunching = !isComingSoon && isLaunching && launchingProfileId && (p.id === launchingProfileId);
            const isBlocked = !isComingSoon && (isRunning || isLaunching) && !isThisRunning && !isThisLaunching;
            const isInst = !isComingSoon && Array.isArray(installedVersions) && installedVersions.includes(p.version);

            btnLaunch.classList.remove('mc-btn-primary', 'mc-btn-red', 'mc-btn-disabled', 'btn-stop-running');
            btnLaunch.disabled = false;

            if (isComingSoon) {
                btnLaunch.classList.add('mc-btn-disabled');
                btnLaunch.disabled = true;
                btnLaunch.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg> <span>Coming Soon</span>';
            } else if (isThisRunning) {
                btnLaunch.classList.add('mc-btn-red', 'btn-stop-running');
                btnLaunch.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg> <span>Stop</span>';
            } else if (isThisLaunching) {
                btnLaunch.classList.add('mc-btn-primary');
                btnLaunch.disabled = true;
                btnLaunch.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> <span>Spouštím...</span>';
            } else if (isBlocked) {
                btnLaunch.classList.add('mc-btn-primary', 'mc-btn-disabled');
                btnLaunch.disabled = true;
                btnLaunch.innerHTML = isInst
                    ? '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M6 4.75a1.25 1.25 0 0 1 1.88-1.08l12.25 7.25a1.25 1.25 0 0 1 0 2.16L7.88 20.33A1.25 1.25 0 0 1 6 19.25V4.75z"></path></svg> <span>Hrát</span>'
                    : '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> <span>Stáhnout</span>';
            } else {
                btnLaunch.classList.add('mc-btn-primary');
                btnLaunch.innerHTML = isInst
                    ? '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M6 4.75a1.25 1.25 0 0 1 1.88-1.08l12.25 7.25a1.25 1.25 0 0 1 0 2.16L7.88 20.33A1.25 1.25 0 0 1 6 19.25V4.75z"></path></svg> <span>Hrát</span>'
                    : '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> <span>Stáhnout</span>';
            }
        }

        const latestVer = String((typeof cachedSystemInfo === 'object' && cachedSystemInfo?.latestSupportedVersion) || '26.4.1').trim() || '26.4.1';
        const canUpgrade = !isComingSoon && Boolean(pVerStr) && !pVerStr.startsWith(latestVer);
        if (btnUpgrade) {
            btnUpgrade.style.display = canUpgrade ? 'flex' : 'none';
            if (upgradeMeta) {
                upgradeMeta.textContent = canUpgrade ? `v${pVerStr} → v${latestVer}` : '';
            }
        }
        if (footer) {
            footer.style.display = profiles.length > 1 ? 'block' : 'none';
        }
        return true;
    }

    function openProfileSideDrawer(profileId, options = {}) {
        const drawer = document.getElementById('profileSideDrawer');
        const workspace = document.getElementById('profilesWorkspace');
        const content = document.getElementById('profileDrawerContent');
        const coverImg = document.getElementById('profileDrawerCoverImg');
        if (!drawer || !profileId) return;

        bindProfileSideDrawerEvents();

        const prevId = inspectedProfileId;
        const wasOpen = drawer.classList.contains('is-open');
        const shouldAnimate = options.animate !== false && wasOpen && Boolean(prevId) && prevId !== profileId;

        inspectedProfileId = profileId;
        syncInspectedCardHighlight(profileId);

        if (workspace) {
            workspace.classList.remove('is-empty');
            workspace.classList.add('is-drawer-open');
        }
        if (!wasOpen) {
            drawer.setAttribute('aria-hidden', 'false');
            drawer.classList.add('is-open');
        }

        if (profileDrawerSwitchTimer) {
            clearTimeout(profileDrawerSwitchTimer);
            profileDrawerSwitchTimer = null;
        }

        if (shouldAnimate && content) {
            content.classList.add('is-switching');
            if (coverImg) coverImg.classList.add('is-fading');
            profileDrawerSwitchTimer = setTimeout(() => {
                profileDrawerSwitchTimer = null;
                if (inspectedProfileId !== profileId) return;
                populateProfileSideDrawer(profileId);
                requestAnimationFrame(() => {
                    content.classList.remove('is-switching');
                    if (coverImg) coverImg.classList.remove('is-fading');
                });
            }, 90);
        } else {
            if (content) content.classList.remove('is-switching');
            if (coverImg) coverImg.classList.remove('is-fading');
            populateProfileSideDrawer(profileId);
        }
    }

    function ensureVerzeDrawerOpen() {
        const workspace = document.getElementById('profilesWorkspace');
        const drawer = document.getElementById('profileSideDrawer');
        const content = document.getElementById('profileDrawerContent');
        const coverImg = document.getElementById('profileDrawerCoverImg');
        const targetId = resolveInspectedProfileId();

        if (!targetId) {
            if (profileDrawerSwitchTimer) {
                clearTimeout(profileDrawerSwitchTimer);
                profileDrawerSwitchTimer = null;
            }
            inspectedProfileId = null;
            syncInspectedCardHighlight(null);
            if (content) content.classList.remove('is-switching');
            if (coverImg) coverImg.classList.remove('is-fading');
            if (workspace) {
                workspace.classList.add('is-empty');
                workspace.classList.remove('is-drawer-open');
            }
            if (drawer) {
                drawer.classList.remove('is-open');
                drawer.setAttribute('aria-hidden', 'true');
            }
            return;
        }

        const wasOpen = Boolean(drawer && drawer.classList.contains('is-open'));
        const isSameProfile = wasOpen && inspectedProfileId === targetId;

        if (isSameProfile) {
            if (workspace) {
                workspace.classList.remove('is-empty');
                workspace.classList.add('is-drawer-open');
            }
            bindProfileSideDrawerEvents();
            syncInspectedCardHighlight(targetId);
            populateProfileSideDrawer(targetId);
            return;
        }

        openProfileSideDrawer(targetId, { animate: false });
    }

    window.ensureVerzeDrawerOpen = ensureVerzeDrawerOpen;

    async function saveDrawerInlineUpdates() {
        const pid = inspectedProfileId;
        if (!pid) return;
        const p = (currentConfig.profiles || []).find(x => x.id === pid);
        if (!p) return;

        const editName = document.getElementById('drawerEditNameInput');
        const editRamSlider = document.getElementById('drawerEditRamSlider');
        const editJvm = document.getElementById('drawerEditJvmInput');
        const titleEl = document.getElementById('profileDrawerTitle');

        const newName = (editName ? editName.value.trim() : '') || p.name || 'Profil';
        const newRam = editRamSlider ? parseInt(editRamSlider.value, 10) : (p.ramMax || currentConfig.ramMax || 4);
        const newJvm = editJvm ? editJvm.value.trim() : (p.jvmArgs || p.customJvmArgs || '');

        try {
            await window.api.updateProfileSettings(pid, {
                name: newName,
                ramMax: newRam,
                loader: p.loader || 'fabric',
                jvmArgs: newJvm,
                customJvmArgs: newJvm,
                icon: p.icon || 'sword'
            });
            p.name = newName;
            p.ramMax = newRam;
            p.jvmArgs = newJvm;
            p.customJvmArgs = newJvm;
            if (titleEl) titleEl.textContent = newName;
            if (editName) editName.value = newName;
            renderProfilesList();
            flashDrawerSaveState('Uloženo');
        } catch (err) {
            showToast('Chyba při ukládání: ' + err.message, 'error');
        }
    }

    function bindProfileSideDrawerEvents() {
        if (profileDrawerEventsBound) return;
        profileDrawerEventsBound = true;

        const btnLaunch = document.getElementById('btnDrawerLaunch');
        const btnMods = document.getElementById('btnDrawerMods');
        const btnSettings = document.getElementById('btnDrawerSettings');
        const btnUpgrade = document.getElementById('btnDrawerUpgrade');
        const btnFolder = document.getElementById('btnDrawerFolder');
        const btnDuplicate = document.getElementById('btnDrawerDuplicate');
        const btnShare = document.getElementById('btnDrawerShare');
        const btnDelete = document.getElementById('btnDrawerDelete');
        const editName = document.getElementById('drawerEditNameInput');
        const editRamSlider = document.getElementById('drawerEditRamSlider');
        const editRamBadge = document.getElementById('drawerEditRamBadge');
        const editJvm = document.getElementById('drawerEditJvmInput');

        if (editName) {
            editName.addEventListener('change', saveDrawerInlineUpdates);
            editName.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    editName.blur();
                }
            });
        }
        if (editRamSlider) {
            editRamSlider.addEventListener('input', () => {
                if (editRamBadge) editRamBadge.textContent = `${editRamSlider.value} GB`;
            });
            editRamSlider.addEventListener('change', saveDrawerInlineUpdates);
        }
        if (editJvm) {
            editJvm.addEventListener('change', saveDrawerInlineUpdates);
            editJvm.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    editJvm.blur();
                }
            });
        }

        if (btnLaunch) {
            btnLaunch.addEventListener('click', async () => {
                const pid = inspectedProfileId;
                if (!pid || btnLaunch.disabled) return;
                const prof = (currentConfig.profiles || []).find(p => p.id === pid);
                if (isComingSoonProfile(prof)) {
                    showToast('Minecraft 26.4 zatím není vydaný.', 'info');
                    return;
                }
                const isThisRunning = isRunning && (runningProfileId ? pid === runningProfileId : pid === currentConfig.activeProfileId);
                if (isThisRunning) {
                    const killConfirmed = await showConfirmModal({
                        title: 'Ukončit hru?',
                        message: 'Chceš ukončit běžící Minecraft proces?',
                        confirmText: 'Ukončit hru',
                        danger: true
                    });
                    if (killConfirmed) {
                        markUserRequestedStop();
                        try {
                            await window.api.killGame();
                        } catch (err) { }
                        resetPlayState();
                    }
                    return;
                }
                if (isRunning || isLaunching) {
                    showToast(isRunning ? 'Hra již běží.' : 'Probíhá stahování nebo spouštění jiné verze.', 'warning');
                    return;
                }
                selectActiveProfile(pid);
                try {
                    await startLaunch(pid, null);
                } catch (err) {
                    showToast('Nepodařilo se spustit hru.', 'error');
                }
            });
        }

        if (btnMods) {
            btnMods.addEventListener('click', () => {
                const pid = inspectedProfileId;
                if (!pid) return;
                if (typeof selectedModsProfileId !== 'undefined') selectedModsProfileId = pid;
                if (typeof switchTab === 'function') switchTab('mods');
                if (typeof renderModsProfileDropdown === 'function') renderModsProfileDropdown();
                if (typeof loadProfileMods === 'function') loadProfileMods(pid);
            });
        }

        if (btnSettings) {
            btnSettings.addEventListener('click', () => {
                const pid = inspectedProfileId;
                if (!pid) return;
                if (typeof openProfileSettingsModal === 'function') openProfileSettingsModal(pid);
            });
        }

        if (btnUpgrade) {
            btnUpgrade.addEventListener('click', () => {
                const pid = inspectedProfileId;
                if (!pid) return;
                if (typeof openUpgradeModal === 'function') openUpgradeModal(pid);
            });
        }

        if (btnFolder) {
            btnFolder.addEventListener('click', async () => {
                const pid = inspectedProfileId;
                if (!pid) return;
                await window.api.openProfileFolder(pid, '');
            });
        }

        if (btnDuplicate) {
            btnDuplicate.addEventListener('click', async () => {
                const pid = inspectedProfileId;
                if (!pid) return;
                if (typeof isDuplicatingProfile !== 'undefined' && isDuplicatingProfile) return;
                if (typeof executeProfileDuplicate === 'function') await executeProfileDuplicate(pid);
            });
        }

        if (btnShare) {
            btnShare.addEventListener('click', () => {
                const pid = inspectedProfileId;
                if (!pid) return;
                if (typeof openProfileSeedModal === 'function') openProfileSeedModal(pid);
            });
        }

        if (btnDelete) {
            btnDelete.addEventListener('click', async () => {
                const pid = inspectedProfileId;
                if (!pid) return;
                if (isRunning || isLaunching) {
                    showToast(isRunning ? 'Nelze mazat profily během běhu hry.' : 'Nelze mazat profily během stahování / spouštění.', 'warning');
                    return;
                }
                const p = (currentConfig.profiles || []).find(x => x.id === pid);
                const pName = p ? p.name : pid;
                if ((currentConfig.profiles || []).length <= 1) {
                    showToast('V launcheru musí zůstat alespoň jeden profil.', 'warning');
                    return;
                }
                const isConfirmed = await showConfirmModal({
                    title: 'Smazat profil?',
                    message: `Opravdu chceš odebrat a odinstalovat profil "${pName}"?`,
                    detail: 'Tato akce profil odstraní a odinstaluje soubory verze, které nepoužívá žádný jiný profil.',
                    confirmText: 'Smazat profil',
                    danger: true
                });
                if (!isConfirmed) return;

                btnDelete.disabled = true;
                try {
                    const res = await window.api.deleteProfile(pid);
                    if (res && res.success) {
                        showToast(`Profil "${pName}" byl odebrán a odinstalován.`, 'success');
                        inspectedProfileId = null;
                        await loadConfiguration();
                        renderProfilesList();
                        ensureVerzeDrawerOpen();
                    } else {
                        showToast(res?.error || 'Profil se nepodařilo odebrat.', 'error');
                    }
                } catch (err) {
                    showToast('Chyba: ' + err.message, 'error');
                } finally {
                    btnDelete.disabled = false;
                }
            });
        }
    }

    function selectActiveProfile(profileId, isManual = true) {
        if (isRunning && runningProfileId && profileId !== runningProfileId) {
            return;
        }
        if (isManual) {
            hasUserManuallySelectedProfile = true;
        }
        currentConfig.activeProfileId = profileId;
        const p = (currentConfig.profiles || []).find(x => x.id === profileId);
        if (p) {
            currentConfig.version = p.version;
            currentConfig.loader = p.loader || 'vanilla';
            updateHeroKeyart(p.version);
            window.api.saveConfig({
                activeProfileId: profileId,
                version: p.version,
                loader: p.loader || 'vanilla'
            });
            appendLog(`[PROFIL] Aktivován profil: ${p.name} (${p.version}, zavaděč: ${(p.loader || 'vanilla').toUpperCase()})`);
            const heroActiveProfileEl = document.getElementById('heroActiveProfileName');
            if (heroActiveProfileEl) {
                heroActiveProfileEl.textContent = formatHeroProfileName(p);
                heroActiveProfileEl.classList.remove('val-pulse');
                void heroActiveProfileEl.offsetWidth;
                heroActiveProfileEl.classList.add('val-pulse');
            }
            syncPrimaryActionButtonsForProfile(p);
            const isInst = !isComingSoonProfile(p) && Array.isArray(installedVersions) && installedVersions.includes(p.version);
            if (sideConsoleStatus && !isRunning && !isLaunching) {
                sideConsoleStatus.textContent = isComingSoonProfile(p)
                    ? `Minecraft ${p.version} zatím není vydaný.`
                    : (isInst
                        ? 'Klient je připraven ke spuštění.'
                        : `Verze ${p.version} není nainstalována.`);
            }
        } else {
            window.api.saveConfig({ activeProfileId: profileId });
        }
        if (!p || !isComingSoonProfile(p)) {
            selectedModsProfileId = profileId;
        }
        if (typeof syncModFilterToProfile === 'function') {
            syncModFilterToProfile(profileId);
        }
        checkWardenProbe();

        document.querySelectorAll('.profile-row-card').forEach(c => {
            if (c.dataset.profileId === profileId) {
                c.classList.add('active-profile');
            } else {
                c.classList.remove('active-profile');
            }
        });
    }

    let hoverPreloadTimer = null;
    let lastHoverPreloadedPid = null;
    let lastHoverPreloadedAt = 0;

    function prewarmLaunchEnvironment(profileId) {
        if (hoverPreloadTimer) clearTimeout(hoverPreloadTimer);
        hoverPreloadTimer = setTimeout(() => {
            const targetPid = profileId || resolveLaunchProfileId();
            if (!targetPid) return;
            const now = Date.now();
            if (targetPid === lastHoverPreloadedPid && (now - lastHoverPreloadedAt) < 120000) return;
            lastHoverPreloadedPid = targetPid;
            lastHoverPreloadedAt = now;
            if (window.api && window.api.preloadLaunchEnvironment) {
                window.api.preloadLaunchEnvironment(targetPid).catch(() => { });
            }
        }, 120);
    }

    if (sidebarPlayBtn) {
        sidebarPlayBtn.addEventListener('click', async () => {
            if (isRunning) {
                const killConfirmed = await showConfirmModal({
                    title: 'Ukončit hru?',
                    message: 'Chceš ukončit běžící Minecraft proces?',
                    confirmText: 'Ukončit hru',
                    danger: true
                });
                if (killConfirmed) {
                    markUserRequestedStop();
                    window.api.killGame().catch(console.error);
                    resetPlayState();
                }
                return;
            }
            if (isLaunching) {
                showToast('Probíhá spouštění nebo stahování verze. Počkej prosím na dokončení.', 'warning');
                return;
            }
            const targetProfileId = resolveLaunchProfileId();
            const targetProf = targetProfileId ? (currentConfig.profiles || []).find(p => p.id === targetProfileId) : null;
            if (!targetProfileId || !targetProf) {
                showToast('Nejprve vytvoř nebo importuj profil.', 'info');
                if (typeof openCreateProfileModal === 'function') openCreateProfileModal();
                return;
            }
            if (isComingSoonProfile(targetProf)) {
                showToast('Minecraft 26.4 zatím není vydaný.', 'info');
                return;
            }
            selectActiveProfile(targetProfileId, true);
            startLaunch(targetProfileId, null);
        });
        sidebarPlayBtn.addEventListener('pointerenter', () => {
            const targetPid = resolveLaunchProfileId();
            const targetProf = targetPid ? (currentConfig.profiles || []).find(p => p.id === targetPid) : null;
            if (targetProf && !isRunning && !isLaunching && !isComingSoonProfile(targetProf)) {
                prewarmLaunchEnvironment(targetPid);
            }
        }, { passive: true });
    }

    // Version tab installer buttons & stop buttons
    document.querySelectorAll('.btn-install-v').forEach(btn => {
        btn.addEventListener('pointerenter', () => {
            if (btn.disabled || isRunning || isLaunching) return;
            const ver = btn.dataset.version;
            const profiles = currentConfig.profiles || [];
            if (profiles.length === 0) return;
            const matched = profiles.find(p => p.id === currentConfig.activeProfileId && p.version === ver) || profiles.find(p => p.version === ver);
            const pid = matched ? matched.id : resolveLaunchProfileId();
            if (pid) prewarmLaunchEnvironment(pid);
        }, { passive: true });
        btn.addEventListener('click', async () => {
            if (btn.disabled) return;
            if (isRunning) {
                showToast('Hra již běží. Před spuštěním nebo stažením jiné verze nejprve ukonči běžící instanci.', 'error');
                return;
            }
            if (isLaunching) {
                showToast('Probíhá stahování nebo spouštění jiné verze. Počkej prosím na dokončení.', 'warning');
                return;
            }
            const ver = btn.dataset.version;
            const profiles = currentConfig.profiles || [];
            if (profiles.length === 0) {
                showToast('Nejprve vytvoř nebo importuj profil.', 'info');
                if (typeof openCreateProfileModal === 'function') openCreateProfileModal();
                return;
            }
            let matchedProfile = profiles.find(p => p.id === currentConfig.activeProfileId && p.version === ver);
            if (!matchedProfile) {
                matchedProfile = profiles.find(p => p.version === ver);
            }
            const pid = matchedProfile ? matchedProfile.id : resolveLaunchProfileId();
            if (!pid) {
                showToast('Nejprve vytvoř nebo importuj profil.', 'info');
                if (typeof openCreateProfileModal === 'function') openCreateProfileModal();
                return;
            }
            selectActiveProfile(pid);
            appendLog(`[PROFIL] Spouštím verzi ${ver}...`);
            refreshVersionStatuses();
            startLaunch(pid, null);
        });
    });

    document.querySelectorAll('.btn-stop-v').forEach(btn => {
        btn.addEventListener('click', async () => {
            appendLog('[LAUNCHER] Zastavuji herní proces na přání uživatele...');
            markUserRequestedStop();
            try {
                await window.api.killGame();
            } catch (e) { }
            resetPlayState();
            refreshVersionStatuses();
        });
    });

    // Version tab modloader selection pills (Vanilla / Fabric)
    document.querySelectorAll('.v-loader-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
            const parent = btn.closest('.v-loader-options');
            if (!parent) return;
            const ver = parent.dataset.version;
            const loader = btn.dataset.loader || 'vanilla';
            parent.querySelectorAll('.v-loader-btn').forEach(b => { b.classList.remove('active'); });
            btn.classList.add('active');

            const profiles = currentConfig.profiles || [];
            let matchedAny = false;
            profiles.forEach(p => {
                if (p.version === ver) {
                    p.loader = loader;
                    matchedAny = true;
                }
            });
            const activeProfile = profiles.find(p => p.id === currentConfig.activeProfileId);
            if (activeProfile && activeProfile.version === ver) {
                currentConfig.loader = loader;
            } else if (!activeProfile || matchedAny) {
                currentConfig.loader = loader;
            }
            await window.api.saveConfig({ profiles, loader: currentConfig.loader });
            showToast(`Zavaděč pro verzi ${ver} nastaven na: ${loader.toUpperCase()}`, 'info');
            appendLog(`[PROFIL] Verze ${ver} nastavena na zavaděč: ${loader.toUpperCase()}`);
            refreshVersionStatuses();
            renderProfilesList();
        });
    });

    const btnCancelDownload = document.getElementById('btnCancelDownload');
    if (btnCancelDownload) {
        btnCancelDownload.addEventListener('click', async () => {
            if (isRunning) {
                appendLog('[LAUNCHER] Ukončuji běžící instanci Minecraftu...');
                if (progressText) progressText.textContent = 'Ukončuji Minecraft...';
                markUserRequestedStop();
                try {
                    await window.api.killGame();
                } catch (err) {
                    console.error('Kill error:', err);
                }
                resetPlayState();
                return;
            }
            appendLog('[LAUNCHER] Stahování / instalace byla zrušena uživatelem. Čistím stažené soubory...');
            if (progressText) progressText.textContent = 'Ruším instalaci a mažu stažená data...';
            try {
                await window.api.cancelLaunch();
            } catch (err) {
                console.error('Cancel error:', err);
            }
            resetPlayState();
            appendLog('[LAUNCHER] Instalace byla zrušena a dočasné soubory smazány.');
        });
    }

    if (globalDownloadChip) {
        globalDownloadChip.addEventListener('click', (e) => {
            if (e.target.closest('#btnCancelGlobalDownload')) return;
            switchTab('play');
        });
    }

    if (btnCancelGlobalDownload) {
        btnCancelGlobalDownload.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (isRunning) {
                appendLog('[LAUNCHER] Ukončuji běžící Minecraft z horní lišty...');
                markUserRequestedStop();
                try {
                    await window.api.killGame();
                } catch (err) {
                    console.error('Kill error:', err);
                }
                resetPlayState();
                return;
            }
            appendLog('[LAUNCHER] Stahování / instalace byla zrušena z horní lišty.');
            if (progressText) progressText.textContent = 'Ruším instalaci a mažu stažená data...';
            if (globalDownloadText) globalDownloadText.textContent = 'Ruším...';
            try {
                await window.api.cancelLaunch();
            } catch (err) {
                console.error('Cancel error:', err);
            }
            resetPlayState();
            appendLog('[LAUNCHER] Instalace byla zrušena a dočasné soubory smazány.');
        });
    }

    // ── Launch Minecraft ────────────────────────────────────────────────────
    async function startLaunch(profileId, serverIp) {
        if (isRunning) {
            const currentRunningPid = runningProfileId || currentConfig.activeProfileId;
            if (profileId === currentRunningPid || (!profileId && currentConfig.activeProfileId === currentRunningPid)) {
                const killConfirmed = await showConfirmModal({
                    title: 'Ukončit hru?',
                    message: 'Chceš ukončit běžící Minecraft proces?',
                    confirmText: 'Ukončit hru',
                    danger: true
                });
                if (killConfirmed) {
                    markUserRequestedStop();
                    await window.api.killGame();
                    resetPlayState();
                }
            } else {
                showToast('Hra již běží. Před spuštěním nebo stažením jiné verze nejprve ukonči běžící instanci.', 'error');
            }
            return;
        }

        if (isLaunching) {
            console.warn('[LAUNCH] Spuštění již probíhá...');
            showToast('Probíhá spouštění nebo stahování verze. Počkej na dokončení.', 'warning');
            return;
        }

        const profiles = currentConfig.profiles || [];
        if (profiles.length === 0) {
            showToast('Nejprve vytvoř nebo importuj profil.', 'info');
            if (typeof openCreateProfileModal === 'function') openCreateProfileModal();
            return;
        }

        const targetPid = profileId || resolveLaunchProfileId();
        const targetProf = targetPid ? profiles.find(x => x.id === targetPid) : null;
        if (!targetPid || !targetProf) {
            showToast('Nejprve vytvoř nebo importuj profil.', 'info');
            if (typeof openCreateProfileModal === 'function') openCreateProfileModal();
            return;
        }
        if (isComingSoonProfile(targetProf)) {
            showToast('Minecraft 26.4 zatím není vydaný.', 'info');
            return;
        }
        if (!isUserAuthenticated()) {
            showToast('Nejprve se přihlas přes Microsoft nebo aktivuj offline testování.', 'info');
            switchTab('play');
            return;
        }

        // ⚡ Blesková vizuální odezva do 16 ms (1. frame):
        isLaunching = true;
        launchingProfileId = targetPid;
        setHeroLaunchCelebration(true);
        if (sidebarPlayBtn) sidebarPlayBtn.style.opacity = '0.5';

        const isAlreadyInstalled = targetProf && Array.isArray(installedVersions) && installedVersions.includes(targetProf.version);
        const initStatusText = isAlreadyInstalled ? 'Příprava herního jádra...' : 'Stahuji verzi a herní data...';
        maxRenderedProgress = 12;
        lastProgressData = { percent: 12, text: initStatusText, downloadedBytes: 0, totalBytes: 0 };
        if (typeof resetDownloadEtaState === 'function') resetDownloadEtaState();
        const friendlyInit = getHumanFriendlyStatus(initStatusText, 12);

        startClientProgressTicker();

        if (progressContainer) {
            progressContainer.style.display = 'flex';
            if (progressBar) progressBar.style.width = `${maxRenderedProgress}%`;
            if (progressPercent) progressPercent.textContent = `${maxRenderedProgress}%`;
            if (progressText) {
                progressText.textContent = friendlyInit;
                progressText.title = initStatusText;
            }
        }
        if (globalDownloadChip) {
            globalDownloadChip.style.display = 'inline-flex';
            if (globalDownloadBar) globalDownloadBar.style.width = `${maxRenderedProgress}%`;
            if (globalDownloadText) globalDownloadText.textContent = `${friendlyInit} (${maxRenderedProgress}%)`;
        }

        renderProfilesList();
        refreshVersionStatuses();

        // ── Kontrola nepovolených módů (Warden Probe) při připojení na MYCHAL SMP ──
        const isMychalServer = serverIp && (
            serverIp.toLowerCase().includes('mychalsmp.net') ||
            serverIp.toLowerCase().includes('mychalsmp.xyz') ||
            serverIp.toLowerCase().includes('mychalsmp') ||
            serverIp === '130.61.89.37'
        );

        if (isMychalServer) {
            try {
                const wardenScan = await window.api.checkWardenProbe(targetPid);
                if (wardenScan && !wardenScan.clean) {
                    currentIllegalMods = wardenScan.illegalMods || [];
                    if (typeof syncWardenBlockedCardButtons === 'function') syncWardenBlockedCardButtons();
                    showToast(`Připojení k MYCHAL SMP zablokováno: V profilu je ${wardenScan.blockedCount} nepovolených módů.`, 'error');
                    appendLog(`[BEZPEČNOST] Připojení k MYCHAL SMP zablokováno systémem Warden. Nalezeny nepovolené modifikace (${wardenScan.blockedCount}).`);
                    resetPlayState();
                    renderProfilesList();
                    openWardenModal();
                    return;
                }
            } catch (wErr) {
                console.warn('[WARDEN] Kontrola selhala:', wErr);
            }
        }

        // 💾 Uložit nastavení pouze v případě reálné změny (isSettingsDirty)
        try {
            if (typeof autoSaveSettings === 'function' && isSettingsDirty) {
                await Promise.race([
                    autoSaveSettings(true, true),
                    new Promise(r => setTimeout(r, 600))
                ]).catch(() => { });
            }
        } catch (_) { }

        const hasBeenPlayed = targetProf && (Boolean(targetProf.lastPlayed) || (typeof targetProf.playtimeSeconds === 'number' && targetProf.playtimeSeconds > 0));
        const hasExplicitLoader = targetProf && Boolean(targetProf.loader) && ['fabric', 'vanilla', 'forge', 'neoforge'].includes(targetProf.loader);

        const suppressAutoOptMods = currentConfig?.autoInstallOptimizationMods === false
            || currentConfig?.clientMode === 'basic';

        // Pokud pro tento profil ještě nebyla vybrána varianta (Vanilla vs Optimalizovaný), zeptáme se:
        // ALE NIKDY se neptáme, pokud:
        // 1. Hráč už profil dříve hrál (lastPlayed / playtime > 0)
        // 2. Verze hry je již stažena/nainstalována (isAlreadyInstalled)
        // 3. Profil má explicitně určený loader (např. záměrně vytvořený Fabric, Vanilla apod.)
        // 4. Uživatel má vypnuté automatické optimalizační módy nebo zvolil základní režim klienta
        if (targetProf && !targetProf.optimizedChosen) {
            if (hasBeenPlayed || isAlreadyInstalled || hasExplicitLoader || suppressAutoOptMods) {
                targetProf.optimizedChosen = (!suppressAutoOptMods && targetProf.loader === 'fabric') ? 'optimized' : 'vanilla';
                try {
                    window.api.saveConfig({ profiles: currentConfig.profiles });
                } catch (_) { }
            } else {
                isLaunching = false;
                setHeroLaunchCelebration(false);
                if (sidebarPlayBtn) sidebarPlayBtn.style.opacity = '1';
                promptFirstLaunchOptimizer(targetProf, () => {
                    startLaunch(targetPid, serverIp);
                });
                return;
            }
        }

        // ── Automatická instalace FPS balíčku + Simple Voice Chat při prvním spuštění Fabric profilu ──
        if (!suppressAutoOptMods && targetProf && targetProf.loader === 'fabric' && targetProf.optimizedChosen !== 'vanilla'
                && !targetProf.defaultsApplied && !targetProf.modpackProjectId && !isRunning) {
            try {
                const optStatus = await window.api.checkOptimizationStatus(targetPid);
                const wantVoicechat = currentConfig?.mods?.voicechat !== false;
                const needsDefaults = !optStatus?.hasSodium
                    || !optStatus?.hasLithium
                    || (wantVoicechat && !optStatus?.hasVoicechat);

                if (needsDefaults) {
                    if (progressContainer) progressContainer.style.display = 'flex';
                    if (globalDownloadChip) globalDownloadChip.style.display = 'inline-flex';
                    if (progressText) progressText.textContent = 'Stahuji FPS módy a Simple Voice Chat...';
                    if (globalDownloadText) globalDownloadText.textContent = 'Stahuji FPS módy a Voice Chat...';
                    appendLog('[SMPCLIENT] Automaticky instaluji výchozí FPS balíček a Simple Voice Chat...');

                    let unlistenOpt = null;
                    if (typeof window.api.onOptimizationProgress === 'function') {
                        unlistenOpt = await window.api.onOptimizationProgress((p) => {
                            const pct = Math.max(5, Math.min(95, Number(p?.percent) || 10));
                            if (progressBar) progressBar.style.width = `${pct}%`;
                            if (progressPercent) progressPercent.textContent = `${pct}%`;
                            if (progressText && p?.status) progressText.textContent = p.status;
                            if (globalDownloadBar) globalDownloadBar.style.width = `${pct}%`;
                            if (globalDownloadText && p?.status) globalDownloadText.textContent = `${p.status} (${pct}%)`;
                        });
                    }
                    try {
                        await window.api.applyProfileOptimization(targetPid);
                    } finally {
                        if (typeof unlistenOpt === 'function') {
                            try { unlistenOpt(); } catch (_) { }
                        }
                    }
                }

                targetProf.defaultsApplied = true;
                try {
                    await window.api.saveConfig({ profiles: currentConfig.profiles });
                } catch (_) { }
            } catch (optErr) {
                console.warn('[SMPCLIENT] Výchozí instalace FPS/VoiceChat selhala:', optErr);
            }
        }

        // ── Automatická kontrola a stažení aktualizací módů před spuštěním ──
        if (targetProf && targetProf.loader !== 'vanilla' && currentConfig.autoUpdateMods !== false && !isRunning) {
            try {
                if (progressContainer) progressContainer.style.display = 'flex';
                if (globalDownloadChip) globalDownloadChip.style.display = 'inline-flex';
                if (progressBar) progressBar.style.width = '10%';
                if (progressPercent) progressPercent.textContent = '10%';
                const friendlyModCheck = getHumanFriendlyStatus('Kontroluji aktualizace módů...', 10);
                if (progressText) {
                    progressText.textContent = friendlyModCheck;
                    progressText.title = 'Kontroluji aktualizace módů...';
                }
                if (globalDownloadBar) globalDownloadBar.style.width = '10%';
                if (globalDownloadText) globalDownloadText.textContent = `${friendlyModCheck} (10%)`;
                if (sideConsoleStatus) sideConsoleStatus.textContent = 'Kontroluji aktualizace módů...';

                appendLog('[AKTUALIZACE MÓDŮ] Kontroluji aktualizace nainstalovaných módů na Modrinthu...');

                const updateRes = await Promise.race([
                    window.api.checkProfileModUpdates(targetPid),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 1500))
                ]).catch(err => {
                    appendLog(`[AKTUALIZACE MÓDŮ] Kontrola přeskočena (${err.message})`);
                    return { success: false, updates: [] };
                });

                const updates = (updateRes && Array.isArray(updateRes.updates)) ? updateRes.updates : [];
                if (updates.length > 0) {
                    appendLog(`[AKTUALIZACE MÓDŮ] Nalezeno ${updates.length} nových verzí módů ke stažení.`);
                    const totalUpdates = updates.length;

                    for (let i = 0; i < totalUpdates; i++) {
                        if (!isLaunching) break;
                        const u = updates[i];
                        const basePct = Math.round(10 + ((i / totalUpdates) * 48));
                        const nextPct = Math.round(10 + (((i + 1) / totalUpdates) * 48));
                        const statusMsg = `Stahuji aktualizaci: ${u.title} (v${u.newVersion}) [${i + 1}/${totalUpdates}]`;
                        const friendlyModDl = getHumanFriendlyStatus(statusMsg, basePct);

                        activePreLaunchModUpdate = {
                            id: u.id,
                            title: u.title,
                            index: i,
                            total: totalUpdates,
                            basePct,
                            nextPct
                        };

                        if (progressBar) progressBar.style.width = `${basePct}%`;
                        if (progressPercent) progressPercent.textContent = `${basePct}%`;
                        if (progressText) {
                            progressText.textContent = friendlyModDl;
                            progressText.title = statusMsg;
                        }
                        if (globalDownloadBar) globalDownloadBar.style.width = `${basePct}%`;
                        if (globalDownloadText) globalDownloadText.textContent = `${friendlyModDl} (${basePct}%)`;
                        if (sideConsoleStatus) sideConsoleStatus.textContent = statusMsg;

                        appendLog(`[AKTUALIZACE MÓDŮ] Stahuji ${u.title} (v${u.newVersion})...`);

                        try {
                            const dlRes = await window.api.downloadModOrPack({
                                id: u.id,
                                title: u.title,
                                projectType: 'mod',
                                version: targetProf.version || '26.3',
                                loader: targetProf.loader || 'fabric',
                                profileId: targetPid,
                                oldFilename: u.oldFilename,
                                directUrl: u.directUrl,
                                filename: u.newFilename
                            });
                            if (dlRes && dlRes.success === false) {
                                const errMsg = dlRes.error || 'Neznámá chyba';
                                console.warn(`Chyba při stahování aktualizace módu ${u.title}:`, errMsg);
                                appendLog(`[AKTUALIZACE MÓDŮ] [VAROVÁNÍ] Selhalo stažení ${u.title}: ${errMsg}`);
                            } else {
                                appendLog(`[AKTUALIZACE MÓDŮ] [OK] ${u.title} úspěšně aktualizován.`);
                            }
                        } catch (dlErr) {
                            console.warn(`Chyba při stahování aktualizace módu ${u.title}:`, dlErr);
                            appendLog(`[AKTUALIZACE MÓDŮ] [VAROVÁNÍ] Selhalo stažení ${u.title}: ${dlErr.message}`);
                        } finally {
                            activePreLaunchModUpdate = null;
                        }
                    }

                    showToast(`Aktualizováno ${totalUpdates} módů před spuštěním.`, 'success');
                    if (progressBar) progressBar.style.width = '60%';
                    if (progressPercent) progressPercent.textContent = '60%';
                    if (globalDownloadBar) globalDownloadBar.style.width = '60%';
                } else {
                    appendLog('[AKTUALIZACE MÓDŮ] Všechny módy jsou aktuální.');
                }
            } catch (modUpErr) {
                console.warn('Chyba při kontrole aktualizací módů:', modUpErr);
            } finally {
                activePreLaunchModUpdate = null;
            }
        }

        const launchStatusText = isAlreadyInstalled ? 'Načítání hry...' : 'Stahuji verzi a herní data...';
        maxRenderedProgress = Math.max(maxRenderedProgress, 18);
        lastProgressData = { percent: 18, text: launchStatusText };
        const friendlyLaunch = getHumanFriendlyStatus(launchStatusText, 18);

        if (progressContainer) {
            progressContainer.style.display = 'flex';
            if (progressBar) progressBar.style.width = `${maxRenderedProgress}%`;
            if (progressPercent) progressPercent.textContent = `${maxRenderedProgress}%`;
            if (progressText) {
                progressText.textContent = friendlyLaunch;
                progressText.title = launchStatusText;
            }
        }

        if (globalDownloadChip) {
            globalDownloadChip.style.display = 'inline-flex';
            if (globalDownloadBar) globalDownloadBar.style.width = `${maxRenderedProgress}%`;
            if (globalDownloadText) globalDownloadText.textContent = `${friendlyLaunch} (${maxRenderedProgress}%)`;
        }

        appendLog(isAlreadyInstalled
            ? `[LAUNCHER] Zahajuji spuštění profilu ${targetProf?.name || targetPid}...`
            : `[LAUNCHER] Zahajuji stahování a instalaci verze ${targetProf?.version || ''}...`);
        if (sideConsoleStatus) sideConsoleStatus.textContent = isAlreadyInstalled ? 'Připravuji herní data a knihovny...' : 'Stahuji verzi a herní data...';

        const actualServerIp = serverIp;

        try {
            const res = await window.api.launchGame(targetPid, actualServerIp);
            if (res && res.success) {
                launchingProfileId = targetPid;
                appendLog('[LAUNCHER] Příprava herního procesu spuštěna...');
            } else if (res && res.sessionExpired) {
                appendLog(`[AUTH] ${res.error}`);
                showToast(res.error || 'Platnost Microsoft účtu vypršela.', 'error');
                alert(res.error || 'Platnost Microsoft účtu vypršela.\nPřihlas se prosím znovu ke svému účtu v launcheru.');
                resetPlayState();
                return;
            } else if (res && res.blockedByWarden) {
                appendLog(`[BEZPEČNOST] ${res.error}`);
                showToast(res.error || 'Spuštění zablokováno: V profilu jsou nepovolené módy.', 'error');
                if (res.illegalMods) currentIllegalMods = res.illegalMods;
                openWardenModal();
                resetPlayState();
                return;
            } else if (res && res.cancelled) {
                appendLog('[LAUNCHER] Spuštění hry bylo zrušeno.');
                resetPlayState();
            } else {
                throw new Error(res.error || 'Neznámá chyba při spouštění');
            }
        } catch (err) {
            console.error('Launch failed:', err);
            appendLog(`[CHYBA SPOUŠTĚNÍ] ${err.message}`);
            alert(`Nepodařilo se spustit Minecraft:\n${err.message}`);
            resetPlayState();
        }
    }

    // ── First Launch Modal Handler ───────────────────────────────────────────
    function promptFirstLaunchOptimizer(profile, onComplete) {
        const modal = document.getElementById('modalFirstLaunchOptimizer');
        const title = document.getElementById('firstLaunchModalTitle');
        const btnClose = document.getElementById('btnCloseFirstLaunchModal');
        const btnOpt = document.getElementById('btnConfirmChooseOptimized');
        const btnVan = document.getElementById('btnConfirmChooseVanilla');
        const progressBox = document.getElementById('firstLaunchOptProgressBox');
        const statusText = document.getElementById('firstLaunchOptStatusText');
        const percentText = document.getElementById('firstLaunchOptPercentText');
        const barFill = document.getElementById('firstLaunchOptProgressBarFill');
        if (!modal) {
            if (onComplete) onComplete();
            return;
        }

        if (title) title.textContent = `Jak chceš spustit ${profile.name || 'Minecraft'}?`;
        if (progressBox) progressBox.style.display = 'none';
        if (barFill) barFill.style.width = '0%';
        if (btnOpt) {
            btnOpt.disabled = false;
            btnOpt.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="currentColor"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg><span>Spustit s optimalizací</span>';
        }
        if (btnVan) btnVan.disabled = false;
        modal.style.display = 'flex';

        function cleanup() {
            modal.style.display = 'none';
            if (progressBox) progressBox.style.display = 'none';
            if (btnOpt) {
                btnOpt.onclick = null;
                btnOpt.disabled = false;
                btnOpt.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="currentColor"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg><span>Spustit s optimalizací</span>';
            }
            if (btnVan) {
                btnVan.onclick = null;
                btnVan.disabled = false;
            }
            if (btnClose) btnClose.onclick = null;
        }

        if (btnClose) {
            btnClose.onclick = () => cleanup();
        }

        if (btnOpt) {
            btnOpt.onclick = async () => {
                btnOpt.disabled = true;
                if (btnVan) btnVan.disabled = true;
                if (progressBox) {
                    progressBox.style.display = 'block';
                    if (statusText) statusText.textContent = 'Příprava optimalizace...';
                    if (percentText) percentText.textContent = '0%';
                    if (barFill) barFill.style.width = '0%';
                }
                btnOpt.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"></circle></svg> Optimalizuji...</span>';
                profile.optimizedChosen = 'optimized';
                profile.defaultsApplied = true;
                profile.loader = 'fabric';
                try {
                    await window.api.applyProfileOptimization(profile.id);
                } catch (_) { }
                await window.api.saveConfig({ profiles: currentConfig.profiles, loader: 'fabric' });
                if (statusText) statusText.textContent = 'Optimalizace dokončena!';
                if (percentText) percentText.textContent = '100%';
                if (barFill) barFill.style.width = '100%';
                showToast('Doporučená optimalizace nastavena.', 'success');
                setTimeout(() => {
                    cleanup();
                    if (onComplete) onComplete();
                }, 400);
            };
        }

        if (btnVan) {
            btnVan.onclick = async () => {
                profile.optimizedChosen = 'vanilla';
                profile.loader = 'vanilla';
                await window.api.saveConfig({ profiles: currentConfig.profiles, loader: 'vanilla' });
                cleanup();
                if (onComplete) onComplete();
            };
        }
    }

    function resetPlayState() {
        stopClientProgressTicker();
        if (gameWindowReadyFallbackTimer) {
            clearTimeout(gameWindowReadyFallbackTimer);
            gameWindowReadyFallbackTimer = null;
        }
        isGameWindowReady = false;
        document.body.classList.remove('launch-handoff');
        isRunning = false;
        runningProfileId = null;
        isStopping = false;
        stoppingAotSaving = false;
        stoppingProfileId = null;
        isLaunching = false;
        launchingProfileId = null;
        setHeroLaunchCelebration(false);
        lastProgressData = null;
        maxRenderedProgress = 0;
        activePreLaunchModUpdate = null;
        if (progressBar) {
            progressBar.classList.remove('is-running');
            progressBar.style.width = '0%';
        }
        if (progressPercent) progressPercent.classList.remove('is-complete');
        if (globalDownloadBar) {
            globalDownloadBar.classList.remove('is-running');
            globalDownloadBar.style.width = '0%';
        }
        if (btnCancelDownload) {
            btnCancelDownload.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg> Zrušit';
            btnCancelDownload.classList.remove('btn-stop-running');
            btnCancelDownload.title = 'Zrušit stahování / spuštění';
        }
        if (progressContainer) {
            progressContainer.style.display = 'none';
        }
        if (globalDownloadChip) {
            globalDownloadChip.style.display = 'none';
        }
        if (sidebarPlayBtn) {
            sidebarPlayBtn.style.opacity = '1';
            sidebarPlayBtn.style.background = 'var(--brand-blue)';
            sidebarPlayBtn.querySelector('span').innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>';
        }
        document.querySelectorAll('.btn-launch-profile').forEach(btn => {
            const pid = btn.dataset.profileId;
            const prof = (currentConfig.profiles || []).find(p => p.id === pid);
            if (isComingSoonProfile(prof)) {
                btn.disabled = true;
                btn.style.opacity = '';
                btn.classList.remove('mc-btn-red', 'mc-btn-green', 'btn-stop-running', 'mc-btn-primary');
                btn.classList.add('is-coming-soon-btn', 'mc-btn-disabled');
                btn.title = 'Minecraft 26.4 zatím není vydaný.';
                btn.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg> Coming Soon</span>';
                return;
            }
            btn.disabled = false;
            btn.style.opacity = '1';
            const isInst = prof && Array.isArray(installedVersions) && installedVersions.includes(prof.version);
            btn.innerHTML = `<span>${isInst ? '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> Hrát' : '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Stáhnout'}</span>`;
            btn.classList.remove('mc-btn-red', 'mc-btn-green', 'is-coming-soon-btn', 'mc-btn-disabled');
            btn.classList.add('mc-btn-primary');
        });
        const activeP = currentConfig.activeProfileId
            ? (currentConfig.profiles || []).find(x => x.id === currentConfig.activeProfileId)
            : null;
        syncPrimaryActionButtonsForProfile(activeP);
        const activeInst = activeP && !isComingSoonProfile(activeP) && Array.isArray(installedVersions) && installedVersions.includes(activeP.version);
        if (sideConsoleStatus) {
            if (!activeP) {
                sideConsoleStatus.textContent = 'Nejprve vytvoř nebo importuj profil.';
            } else {
                sideConsoleStatus.textContent = isComingSoonProfile(activeP)
                    ? `Minecraft ${activeP.version} zatím není vydaný.`
                    : (activeInst
                        ? 'Klient je připraven ke spuštění.'
                        : `Verze ${activeP.version} není nainstalována.`);
            }
        }
        document.querySelectorAll('.v-card-progress').forEach(p => { p.style.display = 'none'; });
        refreshVersionStatuses();
        renderProfilesList();
    }

    // ── Console Output ──────────────────────────────────────────────────────
    const MAX_CONSOLE_LINES = 2000;
    const MAX_CONSOLE_LINE_CHARS = 1500;
    let consoleLogLines = [];
    let consoleFlushRaf = null;

    function normalizeConsoleLine(line) {
        const raw = String(line ?? '').replace(/\r+$/, '');
        if (raw.length > MAX_CONSOLE_LINE_CHARS) {
            return `${raw.slice(0, MAX_CONSOLE_LINE_CHARS)}… [oříznuto]`;
        }
        return raw;
    }

    function flushConsoleLog() {
        consoleFlushRaf = null;
        if (!consoleOutput) return;
        consoleOutput.textContent = consoleLogLines.length > 0
            ? `${consoleLogLines.join('\n')}\n`
            : 'Čekám na spuštění hry...';
        // Avoid forcing synchronous HarfBuzz layout when Settings tab is hidden
        if (consoleOutput.offsetParent !== null) {
            consoleOutput.scrollTop = consoleOutput.scrollHeight;
        }
    }

    function scheduleConsoleFlush() {
        if (consoleFlushRaf !== null || !consoleOutput) return;
        consoleFlushRaf = requestAnimationFrame(flushConsoleLog);
    }

    function appendLog(line) {
        if (!consoleOutput) return;
        consoleLogLines.push(normalizeConsoleLine(line));
        if (consoleLogLines.length > MAX_CONSOLE_LINES) {
            consoleLogLines = consoleLogLines.slice(-MAX_CONSOLE_LINES);
        }
        scheduleConsoleFlush();
    }

    function appendLogsBatch(lines) {
        if (!consoleOutput || !Array.isArray(lines) || lines.length === 0) return;
        const tail = lines.slice(-MAX_CONSOLE_LINES);
        for (let i = 0; i < tail.length; i++) {
            consoleLogLines.push(normalizeConsoleLine(tail[i]));
        }
        if (consoleLogLines.length > MAX_CONSOLE_LINES) {
            consoleLogLines = consoleLogLines.slice(-MAX_CONSOLE_LINES);
        }
        scheduleConsoleFlush();
    }

    function clearConsoleLog() {
        consoleLogLines = [];
        if (consoleFlushRaf !== null) {
            cancelAnimationFrame(consoleFlushRaf);
            consoleFlushRaf = null;
        }
        if (consoleOutput) {
            consoleOutput.textContent = '';
        }
    }

    function getActiveLogProfileId() {
        return runningProfileId || launchingProfileId || currentConfig?.activeProfileId || null;
    }

    function fallbackCopyViaTextarea(text) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try {
            ok = document.execCommand('copy');
        } catch (_) {
            ok = false;
        }
        document.body.removeChild(ta);
        return ok;
    }

    async function copyTextReliably(text) {
        const isWin = window.api && window.api.platform === 'win32';
        if (isWin && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (_) { }
        }
        if (window.api && typeof window.api.copyToClipboard === 'function') {
            try {
                const ok = await window.api.copyToClipboard(text);
                if (ok === true) return true;
            } catch (_) { }
        }
        if (!isWin && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (_) { }
        }
        return fallbackCopyViaTextarea(text);
    }

    async function getFullLogContent() {
        let content = '';
        if (consoleLogLines.length > 0) {
            content += '=== LAUNCHER CONSOLE LOG ===\n' + consoleLogLines.join('\n') + '\n\n';
        } else if (consoleOutput && consoleOutput.textContent && consoleOutput.textContent !== 'Čekám na spuštění hry...') {
            content += '=== LAUNCHER CONSOLE LOG ===\n' + consoleOutput.textContent + '\n\n';
        }
        try {
            if (window.api && typeof window.api.getLatestGameLog === 'function') {
                const diskRes = await window.api.getLatestGameLog(getActiveLogProfileId());
                const diskLog = typeof diskRes === 'string' ? diskRes : (diskRes?.log || '');
                if (diskLog && diskLog.trim().length > 0) {
                    content += '=== MINECRAFT LATEST.LOG ===\n' + diskLog;
                }
            }
        } catch (err) {
            console.error('[GET LATEST LOG]', err);
        }
        if (!content.trim()) {
            content = consoleOutput?.textContent || 'Žádné zaznamenané logy.';
        }
        return content;
    }

    if (btnCopyLog) {
        btnCopyLog.addEventListener('click', async () => {
            try {
                const logText = await getFullLogContent();
                const copied = await copyTextReliably(logText);
                if (!copied) {
                    showToast('Nepodařilo se zkopírovat log do schránky.', 'error');
                    return;
                }
                temporaryButtonText(
                    btnCopyLog,
                    '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg> <span>Zkopírováno</span>',
                    1800
                );
            } catch (err) {
                console.error('[COPY LOG]', err);
                showToast('Nepodařilo se zkopírovat log.', 'error');
            }
        });
    }

    if (btnOpenLogEditor) {
        btnOpenLogEditor.addEventListener('click', async () => {
            try {
                if (window.api && typeof window.api.openLogInEditor === 'function') {
                    const res = await window.api.openLogInEditor(getActiveLogProfileId());
                    if (!res || res.success === false) {
                        showToast(res?.error || 'Nepodařilo se otevřít log v editoru.', 'error');
                        return;
                    }
                    showToast('Otevírám latest.log v textovém editoru...', 'info');
                }
            } catch (err) {
                console.error('[OPEN LOG EDITOR]', err);
                showToast('Chyba při otevírání logu.', 'error');
            }
        });
    }

    if (btnDownloadLog) {
        btnDownloadLog.addEventListener('click', async () => {
            try {
                const logText = await getFullLogContent();
                const activePid = getActiveLogProfileId();
                const downloadFn = (window.api && typeof window.api.downloadLogMog === 'function')
                    ? window.api.downloadLogMog
                    : (window.api ? window.api.downloadLogMyco : null);
                if (downloadFn) {
                    const res = await downloadFn(logText, activePid);
                    if (res && res.success) {
                        showToast('Log byl úspěšně uložen do .mog (připraven pro Poznámkový blok i AI)!', 'success');
                        return;
                    }
                    if (res && res.canceled) {
                        return;
                    }
                    if (res && res.error) {
                        showToast(res.error, 'error');
                        return;
                    }
                }

                // Fallback pro prohlížečové stažení
                const blob = new Blob([logText], { type: 'text/plain;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                const dateStr = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
                a.download = `mychalsmp-log-${dateStr}.txt`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
                showToast('Log byl úspěšně stažen!', 'success');
            } catch (err) {
                console.error('[DOWNLOAD LOG]', err);
                showToast('Nepodařilo se stáhnout log.', 'error');
            }
        });
    }

    if (btnOpenLogFolder) {
        btnOpenLogFolder.addEventListener('click', async () => {
            if (window.api && typeof window.api.openLogsFolder === 'function') {
                try {
                    const res = await window.api.openLogsFolder(getActiveLogProfileId());
                    if (res && res.success === false) {
                        showToast(res.error || 'Nepodařilo se otevřít složku s logy.', 'error');
                        return;
                    }
                    showToast('Otevírám složku s logy...', 'info');
                } catch (err) {
                    console.error('[OPEN LOGS FOLDER]', err);
                    showToast('Nepodařilo se otevřít složku s logy.', 'error');
                }
            }
        });
    }

    if (btnClearLog) {
        btnClearLog.addEventListener('click', () => {
            clearConsoleLog();
        });
    }

    // ── IPC Launch Events ───────────────────────────────────────────────────
    window.api.onProgress((data) => {
        lastProgressData = data;
        const rawPercent = Math.min(Math.max(data.percent || 0, 0), 100);
        const lowerText = String(data.text || '').toLowerCase();
        if (lowerText.includes('ukončuji') || lowerText.includes('ukládám aot')) {
            updateLaunchProgressUI(100, data.text);
            return;
        }
        if (rawPercent >= 100 || lowerText.includes('minecraft běží')) {
            markGameWindowReady();
            return;
        }
        if (isGameWindowReady) return;
        updateLaunchProgressUI(rawPercent, data.text, {
            downloadedBytes: data.downloadedBytes,
            totalBytes: data.totalBytes
        });
    });

    if (window.api && typeof window.api.onGameStopping === 'function') {
        window.api.onGameStopping((data) => {
            isStopping = true;
            stoppingAotSaving = Boolean(data && data.aotSaving);
            stoppingProfileId = (data && data.profileId) ? data.profileId : (runningProfileId || currentConfig.activeProfileId);
            const text = 'Ukládám…';
            updateLaunchProgressUI(100, text);
            if (sideConsoleStatus) sideConsoleStatus.textContent = text;
            renderProfilesList();
        });
    }

    window.api.onLog((line) => {
        appendLog(line);
        // Živé milníky herního procesu zachycené přímo v rendereru
        if ((isLaunching || isRunning) && !isGameWindowReady && typeof line === 'string') {
            if (line.includes('OpenAL initialized') || line.includes('Sound engine started') || (line.includes('Created:') && line.includes('textures-atlas'))) {
                markGameWindowReady();
            } else if (line.includes('Loading Minecraft') || line.includes('Fabric Loader')) {
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 68), 'Zavádění zavaděče Fabric a herního jádra...');
            } else if (line.includes('Loading ') && line.includes('mods')) {
                const modMatch = line.match(/Loading\s+(\d+)\s+mods/i);
                const modTxt = modMatch ? `Zavádění ${modMatch[1]} módů a doplňků...` : 'Zavádění herních módů a doplňků...';
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 74), modTxt);
            } else if (line.includes('SpongePowered MIXIN') || line.includes('MixinExtras')) {
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 82), 'Aplikace herních optimalizací (Mixin)...');
            } else if (line.includes('Searching for graphics') || line.includes('Found graphics adapter') || line.includes('Sodium')) {
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 87), 'Inicializace grafické karty a GPU...');
            } else if (line.includes('Datafixer') || line.includes('Datafixer optimizations')) {
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 91), 'Optimalizace herních struktur a dat...');
            } else if (line.includes('Backend library: LWJGL') || line.includes('Setting user:')) {
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 95), 'Vytváření herního okna...');
            } else if (line.includes('Using graphics backend') || line.includes('GL_') || line.includes('VK_')) {
                updateLaunchProgressUI(Math.max(maxRenderedProgress, 98), 'Otevírání Minecraftu...');
            }
        }
    });

    function handleLaunchExitEvent(data) {
        const exitCode = (typeof data === 'object' && data !== null) ? data.exitCode : data;
        appendLog(`[LAUNCHER] Proces hry ukončen (kód: ${exitCode}).`);
        if (typeof data === 'object' && data !== null && data.sessionSeconds > 0) {
            const playedMins = Math.round(data.sessionSeconds / 60);
            const addedText = playedMins < 1 ? '< 1 min' : `${playedMins} min`;
            appendLog(`[HERNÍ ČAS] Zaznamenán nový odehraný čas: +${addedText} (Celkem: ${formatPlaytime(data.totalPlaytime)}).`);
        }
        resetPlayState();
        resumeLauncherBackgroundActivity();
        if (progressContainer) progressContainer.style.display = 'none';
        if (globalDownloadChip) globalDownloadChip.style.display = 'none';
        if (typeof resetDownloadEtaState === 'function') resetDownloadEtaState();

        // Refresh profiles & servers to display updated playtime
        window.api.getConfig().then(cfg => {
            if (cfg) {
                currentConfig = cfg;
                renderProfilesList();
                renderServerTracker();
                renderServersFullTab();
                if (typeof initHeroSkinViewer3D === 'function' && shouldShowHeroSkin()) {
                    initHeroSkinViewer3D();
                }
            }
        });
    }

    window.api.onExit(handleLaunchExitEvent);

    // Live Playtime & Session Updates
    if (window.api && window.api.onPlaytimeUpdated) {
        window.api.onPlaytimeUpdated((data) => {
            if (!data) return;
            if (data.profileId && currentConfig && Array.isArray(currentConfig.profiles)) {
                const targetProf = currentConfig.profiles.find(p => p.id === data.profileId);
                if (targetProf) {
                    targetProf.playtimeSeconds = data.totalPlaytime || ((targetProf.playtimeSeconds || 0) + (data.addedSeconds || 0));
                    targetProf.lastPlayed = Date.now();
                    renderProfilesList();
                }
            }

            if (data.serverIp && currentConfig && Array.isArray(currentConfig.servers)) {
                const cleanSrv = data.serverIp.toLowerCase().trim();
                const matchedSrv = currentConfig.servers.find(s => {
                    const ip = (s.ip || '').toLowerCase();
                    const sub = (s.subdomain || '').toLowerCase();
                    const backup = (s.backupIp || '').toLowerCase();
                    const isM = (cleanSrv.includes('mychalsmp') || cleanSrv === '130.61.89.37') && (s.id === 'mychalsmp' || s.ip === 'mychalsmp.net' || s.ip === 'mychalsmp.xyz');
                    return ip === cleanSrv || sub === cleanSrv || backup === cleanSrv || isM;
                });
                if (matchedSrv) {
                    matchedSrv.playtimeSeconds = (Number(matchedSrv.playtimeSeconds) || 0) + (data.addedSeconds || 0);
                    renderServerTracker();
                    renderServersFullTab();
                }
            }
        });
    }

    if (window.api && window.api.onServersUpdated) {
        window.api.onServersUpdated((newServers) => {
            if (Array.isArray(newServers)) {
                currentConfig.servers = newServers;
                renderServerTracker();
                renderServersFullTab();
            }
        });
    }

    // Zero-overhead during gameplay & background pause (Tray restore)
    if (window.api && window.api.onGameWindowReady) {
        window.api.onGameWindowReady(() => {
            markGameWindowReady();
        });
    }

    if (window.api && window.api.onGameStarted) {
        window.api.onGameStarted((data) => {
            appendLog('[VÝKON] Hra spuštěna – plynulý přechod (Launch Handoff) do herního okna, launcher minimalizován do Tray lišty.');
            document.body.classList.add('launch-handoff');
            setTimeout(() => {
                document.body.classList.remove('launch-handoff');
            }, 400);
            stopClientProgressTicker();
            isRunning = true;
            isStopping = false;
            stoppingAotSaving = false;
            stoppingProfileId = null;
            autoRelaunchAttempts = 0;
            isLaunching = false;
            launchingProfileId = null;
            if (progressContainer) progressContainer.style.display = 'none';
            if (gameWindowReadyFallbackTimer) clearTimeout(gameWindowReadyFallbackTimer);
            gameWindowReadyFallbackTimer = setTimeout(() => {
                if (isRunning && !isGameWindowReady) {
                    markGameWindowReady();
                }
            }, 8000);
            if (data && data.profileId) {
                runningProfileId = data.profileId;
            } else if (!runningProfileId) {
                runningProfileId = currentConfig.activeProfileId;
            }
            const activePid = runningProfileId || currentConfig.activeProfileId;
            const launchedProfile = (currentConfig.profiles || []).find(x => x.id === activePid);
            if (launchedProfile) {
                launchedProfile.lastPlayed = Date.now();
                currentConfig.activeProfileId = activePid;
                window.api.saveConfig({ profiles: currentConfig.profiles, activeProfileId: activePid });
            }
            window.api.getInstalledVersions().then(v => { installedVersions = v; }).catch(() => { });
            setHeroLaunchCelebration(false);
            if (sidebarPlayBtn) {
                sidebarPlayBtn.style.opacity = '1';
                sidebarPlayBtn.style.background = '#ef4444';
                sidebarPlayBtn.querySelector('span').innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg> Stop';
            }
            if (sideConsoleStatus) sideConsoleStatus.textContent = 'Hra běží.';
            if (btnCancelDownload) {
                btnCancelDownload.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg> Ukončit';
                btnCancelDownload.classList.add('btn-stop-running');
                btnCancelDownload.title = 'Ukončit Minecraft';
            }
            renderProfilesList();
            refreshVersionStatuses();
            if (document.hidden) {
                pauseLauncherBackgroundActivity();
            }
        });
    }

    if (window.api && window.api.onGameStopped) {
        window.api.onGameStopped(() => {
            document.body.classList.remove('launch-handoff');
            if (isRunning || isLaunching) {
                appendLog('[VÝKON] Hra ukončena – okno launcheru obnoveno ze systémové lišty.');
                resetPlayState();
            }
            if (isLauncherSuspendedInTray) {
                resumeLauncherBackgroundActivity();
            }
        });
    }

    // ── Screenshots Gallery Modal ───────────────────────────────────────────
    const modalScreenshotsGallery = document.getElementById('modalScreenshotsGallery');
    const btnOpenScreenshotsModal = document.getElementById('btnOpenScreenshotsModal');
    const btnCloseScreenshotsModal = document.getElementById('btnCloseScreenshotsModal');
    const btnOpenScreenshotsFolder = document.getElementById('btnOpenScreenshotsFolder');
    const screenshotsGridContainer = document.getElementById('screenshotsGridContainer');

    async function loadScreenshotsGallery() {
        if (!screenshotsGridContainer) return;
        screenshotsGridContainer.innerHTML = '<div class="mods-loading">Načítám screenshoty...</div>';
        try {
            const profId = currentConfig.activeProfileId;
            const res = await window.api.getProfileScreenshots(profId);
            if (!res || !res.success) {
                screenshotsGridContainer.innerHTML = `<div class="empty-mods-state"><p>Chyba při načítání screenshotů: ${escapeHtml(res?.error || 'Neznámá chyba')}</p></div>`;
                return;
            }

            const items = res.screenshots || [];
            if (items.length === 0) {
                screenshotsGridContainer.innerHTML = `
                    <div class="empty-mods-state" style="grid-column: 1 / -1; padding: 40px 20px;">
                        <div class="empty-mods-icon">
                            <svg class="ui-icon-svg ui-icon-svg--xl" viewBox="0 0 24 24">
                                <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                                <circle cx="8.5" cy="8.5" r="1.5"/>
                                <polyline points="21 15 16 10 5 21"/>
                            </svg>
                        </div>
                        <div class="empty-mods-title">Žádné screenshoty</div>
                        <p class="empty-mods-desc">V launcheru zatím nejsou žádné uložené screenshoty ze hry.</p>
                    </div>
                `;
                return;
            }

            screenshotsGridContainer.innerHTML = items.map(sc => `
                <div class="screenshot-card" data-path="${escapeHtml(sc.fullPath)}">
                    <div class="screenshot-thumb-box" title="Otevřít">
                        <img src="${escapeHtml(toAssetSafeUrl(sc.fullPath || sc.thumbUrl))}" alt="${escapeHtml(sc.filename)}" class="screenshot-thumb-img" loading="lazy">
                        <div class="screenshot-overlay">
                            <button type="button" class="btn-screenshot-copy" data-path="${escapeHtml(sc.fullPath)}" title="Kopírovat do schránky">
                                <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24">
                                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                                </svg>
                                <span>Kopírovat</span>
                            </button>
                        </div>
                    </div>
                    <div class="screenshot-info">
                        <div class="screenshot-name" title="${escapeHtml(sc.filename)}">${escapeHtml(sc.filename)}</div>
                        <div class="screenshot-meta">
                            ${sc.profileName ? `<span class="sc-profile-badge" style="background: rgba(255,255,255,0.06); padding: 2px 6px; border-radius: 4px; font-size: 11px; color: #94a3b8; border: 1px solid rgba(255,255,255,0.08);">${escapeHtml(sc.profileName)}</span> <span>•</span>` : ''}
                            <span>${escapeHtml(sc.dateFormatted)}</span>
                            <span>•</span>
                            <span>${escapeHtml(sc.sizeFormatted)}</span>
                        </div>
                        <div class="screenshot-actions">
                            <button type="button" class="mc-btn mc-btn-secondary btn-sm btn-open-single-sc" data-path="${escapeHtml(sc.fullPath)}" title="Otevřít">
                                Otevřít
                            </button>
                            <button type="button" class="mc-btn btn-sm btn-delete-single-sc" data-path="${escapeHtml(sc.fullPath)}" style="color: #f51515;" title="Smazat">
                                <svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--red" viewBox="0 0 24 24">
                                    <polyline points="3 6 5 6 21 6"></polyline>
                                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                                </svg>
                            </button>
                        </div>
                    </div>
                </div>
            `).join('');

            // Bind Copy to Clipboard
            screenshotsGridContainer.querySelectorAll('.btn-screenshot-copy').forEach(btn => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const fullPath = btn.dataset.path;
                    try {
                        const cRes = await window.api.copyScreenshotToClipboard(fullPath);
                        if (cRes && cRes.success) {
                            showToast('Screenshot zkopírován do schránky.', 'success');
                        } else {
                            showToast('Chyba při kopírování: ' + (cRes?.error || 'Neznámá'), 'error');
                        }
                    } catch (err) {
                        showToast('Chyba: ' + err.message, 'error');
                    }
                };
            });

            // Bind Open File
            screenshotsGridContainer.querySelectorAll('.btn-open-single-sc').forEach(btn => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const fullPath = btn.dataset.path;
                    await window.api.openFilePath(fullPath);
                };
            });

            // Clicking thumbnail opens file too
            screenshotsGridContainer.querySelectorAll('.screenshot-thumb-box').forEach(box => {
                box.onclick = async () => {
                    const card = box.closest('.screenshot-card');
                    if (card?.dataset?.path) {
                        await window.api.openFilePath(card.dataset.path);
                    }
                };
            });

            // Bind Delete
            screenshotsGridContainer.querySelectorAll('.btn-delete-single-sc').forEach(btn => {
                btn.onclick = async (e) => {
                    e.stopPropagation();
                    const fullPath = btn.dataset.path;
                    const confirmed = await showConfirmModal({
                        title: 'Smazat screenshot?',
                        message: 'Opravdu chceš trvale smazat tento screenshot?',
                        confirmText: 'Smazat',
                        danger: true
                    });
                    if (!confirmed) return;
                    try {
                        const dRes = await window.api.deleteScreenshot(fullPath);
                        if (dRes && dRes.success) {
                            showToast('Screenshot byl smazán.', 'info');
                            loadScreenshotsGallery();
                        } else {
                            showToast('Chyba při mazání: ' + (dRes?.error || 'Neznámá chyba'), 'error');
                        }
                    } catch (err) {
                        showToast('Chyba: ' + err.message, 'error');
                    }
                };
            });

        } catch (e) {
            screenshotsGridContainer.innerHTML = `<div class="empty-mods-state"><p>Chyba při načítání galerie: ${escapeHtml(e.message)}</p></div>`;
        }
    }

    if (btnOpenScreenshotsModal) {
        btnOpenScreenshotsModal.addEventListener('click', () => {
            if (modalScreenshotsGallery) {
                modalScreenshotsGallery.style.display = 'flex';
                loadScreenshotsGallery();
            }
        });
    }

    if (btnCloseScreenshotsModal) {
        btnCloseScreenshotsModal.addEventListener('click', () => {
            if (modalScreenshotsGallery) modalScreenshotsGallery.style.display = 'none';
        });
    }

    if (btnOpenScreenshotsFolder) {
        btnOpenScreenshotsFolder.addEventListener('click', async () => {
            const profId = currentConfig.activeProfileId;
            if (!profId) {
                showToast('Nejprve vytvoř nebo importuj profil.', 'info');
                return;
            }
            await window.api.openProfileFolder(profId, 'screenshots');
        });
    }

    if (modalScreenshotsGallery) {
        modalScreenshotsGallery.addEventListener('click', (e) => {
            if (e.target === modalScreenshotsGallery) {
                modalScreenshotsGallery.style.display = 'none';
            }
        });
    }

    // ==========================================
    // CRASH ANALYZER & AUTONOMOUS REPAIR
    // ==========================================
    const modalCrashAnalyzer = document.getElementById('modalCrashAnalyzer');
    const btnCloseCrashModal = document.getElementById('btnCloseCrashModal');
    const btnDismissCrashModal = document.getElementById('btnDismissCrashModal');
    const btnApplyCrashFix = document.getElementById('btnApplyCrashFix');
    const btnOpenCrashFullReport = document.getElementById('btnOpenCrashFullReport');

    let currentCrashData = null;
    let activeCrashFixPromise = null;
    let userAcknowledgedWhileFixing = false;

    function closeCrashModal() {
        if (modalCrashAnalyzer) modalCrashAnalyzer.style.display = 'none';
        currentCrashData = null;
    }

    if (btnCloseCrashModal) btnCloseCrashModal.addEventListener('click', closeCrashModal);
    if (btnDismissCrashModal) btnDismissCrashModal.addEventListener('click', closeCrashModal);

    let autoRelaunchAttempts = 0;

    function handleCrashReportEvent(crashData) {
            setHeroLaunchCelebration(false);
            if (!crashData || !modalCrashAnalyzer) return;
            if (userRequestedGameStop || crashData.isCleanShutdown || crashData.hasCrash === false) {
                console.log('[CRASH ANALYZER] Ignoruji pád – hra byla ukončena záměrně uživatelem nebo systémem.');
                return;
            }
            currentCrashData = crashData;
            activeCrashFixPromise = null;
            userAcknowledgedWhileFixing = false;

            const isAlreadyFixed = !!(crashData.fixed || crashData.autoFixed);

            // Automatické znovuspuštění bez obtěžování hráče dialogem, pokud byl pád automaticky opraven (např. nekompatibilní mód vyřazen)
            if (isAlreadyFixed && autoRelaunchAttempts < 2) {
                autoRelaunchAttempts++;
                const disabledNames = Array.isArray(crashData.disabledMods)
                    ? crashData.disabledMods.map(m => m.name || m.id).join(', ')
                    : '';
                const reasonMsg = disabledNames
                    ? `Nekompatibilní mód (${disabledNames}) byl automaticky vyřazen (.disabled). Spouštím hru...`
                    : 'Pád hry byl automaticky opraven. Spouštím hru znovu...';

                showToast(reasonMsg, 'warning');
                appendLog(`[CRASH AUTO-RECOVER] ${reasonMsg}`);

                setTimeout(() => {
                    if (sidebarPlayBtn && !sidebarPlayBtn.disabled) {
                        sidebarPlayBtn.click();
                    } else if (typeof startLaunch === 'function') {
                        const targetProfileId = resolveLaunchProfileId();
                        startLaunch(targetProfileId, null);
                    }
                }, 800);
                return;
            }

            const titleElem = document.getElementById('crashAnalyzerTitle');
            const subElem = document.getElementById('crashAnalyzerSubtitle');
            const badgeElem = document.getElementById('crashExitCodeBadge');
            const headElem = document.getElementById('crashCauseHead');
            const descElem = document.getElementById('crashCauseDesc');
            const recElem = document.getElementById('crashRecommendation');
            const logElem = document.getElementById('crashLogExcerpt');
            const fixTextElem = document.getElementById('btnApplyCrashFixText');
            const repairBanner = document.getElementById('crashAutoRepairBanner');
            const repairTitle = document.getElementById('crashAutoRepairTitle');
            const repairDesc = document.getElementById('crashAutoRepairDesc');
            const repairIcon = document.getElementById('crashAutoRepairIcon');
            const diagCard = document.getElementById('crashDiagCard');
            const modalIconSvg = document.getElementById('crashModalIconSvg');

            const hasActionableFix = !!(crashData.autoFix && !isAlreadyFixed);

            if (descElem) {
                descElem.textContent = crashData.description || crashData.message || 'Neznámá chyba.';
                descElem.style.color = '#94a3b8';
            }
            if (logElem) {
                logElem.textContent = crashData.stackExcerpt || crashData.rawLog || 'Žádné podrobnosti k dispozici.';
                logElem.style.color = '#94a3b8';
            }

            if (isAlreadyFixed) {
                if (titleElem) {
                    titleElem.textContent = crashData.title || 'Hra opravena';
                    titleElem.style.color = '#21DE00';
                }
                if (subElem) {
                    subElem.textContent = 'Automatická oprava dokončena';
                    subElem.style.color = '#94a3b8';
                }
                if (badgeElem) {
                    badgeElem.textContent = 'Opraveno';
                    badgeElem.style.background = '#21DE00';
                    badgeElem.style.color = '#0a0a0c';
                }
                if (headElem) {
                    headElem.textContent = crashData.title || 'Vyřešeno';
                    headElem.style.color = '#21DE00';
                }
                if (diagCard) {
                    diagCard.style.background = 'rgba(33, 222, 0, 0.08)';
                    diagCard.style.border = '1px solid rgba(33, 222, 0, 0.3)';
                }
                if (modalIconSvg) {
                    modalIconSvg.className = 'ui-icon-svg ui-icon-svg--lg ui-icon-svg--green';
                    modalIconSvg.innerHTML = '<polyline points="20 6 9 17 4 12"></polyline>';
                }
                if (repairBanner) {
                    repairBanner.style.display = 'flex';
                    repairBanner.style.background = 'rgba(33, 222, 0, 0.12)';
                    repairBanner.style.border = '1px solid rgba(33, 222, 0, 0.35)';
                    if (repairTitle) {
                        repairTitle.textContent = 'Automaticky opraveno';
                        repairTitle.style.color = '#21DE00';
                    }
                    if (repairDesc) {
                        repairDesc.textContent = crashData.recommendation || 'Opravy byly úspěšně aplikovány.';
                        repairDesc.style.color = '#94a3b8';
                    }
                    if (repairIcon) {
                        repairIcon.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg>';
                    }
                }
                if (recElem) {
                    recElem.textContent = crashData.recommendation || 'Můžeš hru ihned spustit znovu.';
                    recElem.style.color = '#21DE00';
                }
                if (typeof loadInstalledMods === 'function') {
                    loadInstalledMods();
                }
                if (btnApplyCrashFix) {
                    btnApplyCrashFix.style.display = 'inline-flex';
                    btnApplyCrashFix.className = 'mc-btn mc-btn-green';
                    if (fixTextElem) {
                        fixTextElem.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> <span>Rozumím (Spustit hru)</span>';
                    }
                }
            } else if (hasActionableFix) {
                if (titleElem) {
                    titleElem.textContent = crashData.title || 'Pád hry';
                    titleElem.style.color = '#f51515';
                }
                if (subElem) {
                    subElem.textContent = 'Automatická oprava probíhá';
                    subElem.style.color = '#94a3b8';
                }
                if (badgeElem) {
                    badgeElem.textContent = 'Opravuji...';
                    badgeElem.style.background = '#0a67e5';
                    badgeElem.style.color = '#ffffff';
                }
                if (headElem) {
                    headElem.textContent = 'Příčina: ' + (crashData.title || 'Neznámá chyba');
                    headElem.style.color = '#f51515';
                }
                if (diagCard) {
                    diagCard.style.background = 'rgba(245, 21, 21, 0.08)';
                    diagCard.style.border = '1px solid rgba(245, 21, 21, 0.25)';
                }
                if (modalIconSvg) {
                    modalIconSvg.className = 'ui-icon-svg ui-icon-svg--lg ui-icon-svg--red';
                    modalIconSvg.innerHTML = '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line>';
                }
                if (repairBanner) {
                    repairBanner.style.display = 'flex';
                    repairBanner.style.background = 'rgba(10, 103, 229, 0.12)';
                    repairBanner.style.border = '1px solid rgba(10, 103, 229, 0.3)';
                    if (repairTitle) {
                        repairTitle.textContent = 'Automatická oprava probíhá';
                        repairTitle.style.color = '#0a67e5';
                    }
                    if (repairDesc) {
                        repairDesc.textContent = 'Aplikuji opravy...';
                        repairDesc.style.color = '#94a3b8';
                    }
                    if (repairIcon) {
                        repairIcon.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-spin" style="color: #0a67e5;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg>';
                    }
                }
                if (recElem) {
                    recElem.textContent = crashData.recommendation || 'Probíhá automatické řešení chyby...';
                    recElem.style.color = '#0a67e5';
                }
                if (btnApplyCrashFix) {
                    btnApplyCrashFix.style.display = 'inline-flex';
                    btnApplyCrashFix.className = 'mc-btn mc-btn-secondary';
                    if (fixTextElem) {
                        fixTextElem.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>Opravuji... (OK)</span>';
                    }
                }

                // Autonomously start applying the fix right now while user looks at modal
                appendLog(`[AUTOPILOT OPRAV] [OPRAVA] Spouštím automatickou opravu v pozadí: ${crashData.autoFix.id}`);
                activeCrashFixPromise = window.api.applyCrashFix(crashData.autoFix, currentConfig.activeProfileId)
                    .then(async (res) => {
                        activeCrashFixPromise = null;
                        if (res && res.success) {
                            if (currentCrashData) {
                                currentCrashData.fixed = true;
                                currentCrashData.autoFixed = true;
                            }
                            if (titleElem) {
                                titleElem.textContent = 'Hra opravena';
                                titleElem.style.color = '#21DE00';
                            }
                            if (subElem) {
                                subElem.textContent = 'Automatická oprava dokončena';
                                subElem.style.color = '#94a3b8';
                            }
                            if (badgeElem) {
                                badgeElem.textContent = 'Opraveno';
                                badgeElem.style.background = '#21DE00';
                                badgeElem.style.color = '#0a0a0c';
                            }
                            if (headElem) {
                                headElem.textContent = 'Problém byl vyřešen';
                                headElem.style.color = '#21DE00';
                            }
                            if (diagCard) {
                                diagCard.style.background = 'rgba(33, 222, 0, 0.08)';
                                diagCard.style.border = '1px solid rgba(33, 222, 0, 0.3)';
                            }
                            if (modalIconSvg) {
                                modalIconSvg.className = 'ui-icon-svg ui-icon-svg--lg ui-icon-svg--green';
                                modalIconSvg.innerHTML = '<polyline points="20 6 9 17 4 12"></polyline>';
                            }
                            if (repairBanner) {
                                repairBanner.style.background = 'rgba(33, 222, 0, 0.12)';
                                repairBanner.style.border = '1px solid rgba(33, 222, 0, 0.35)';
                                if (repairTitle) {
                                    repairTitle.textContent = 'Automaticky opraveno';
                                    repairTitle.style.color = '#21DE00';
                                }
                                if (repairDesc) {
                                    repairDesc.textContent = res.message || 'Opravy byly úspěšně aplikovány.';
                                    repairDesc.style.color = '#94a3b8';
                                }
                                if (repairIcon) {
                                    repairIcon.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--green" viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg>';
                                }
                            }
                            if (recElem) {
                                recElem.textContent = res.message || 'Hra je opravena a připravena ke spuštění.';
                                recElem.style.color = '#21DE00';
                            }
                            if (btnApplyCrashFix) {
                                btnApplyCrashFix.className = 'mc-btn mc-btn-green';
                                if (fixTextElem) {
                                    fixTextElem.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> <span>Rozumím (Spustit hru)</span>';
                                }
                            }

                            if (typeof loadInstalledMods === 'function') loadInstalledMods();
                            const updatedCfg = await window.api.getConfig();
                            if (updatedCfg) {
                                currentConfig = updatedCfg;
                                if (ramSlider && updatedCfg.ramMax) {
                                    if (ramSliderController) {
                                        ramSliderController.setValue(updatedCfg.ramMax, true);
                                    } else {
                                        ramSlider.value = updatedCfg.ramMax;
                                        updateSliderVisuals(ramSlider, ramValueBadge);
                                    }
                                }
                                if (javaPathInput && updatedCfg.javaPath) {
                                    javaPathInput.value = updatedCfg.javaPath;
                                }
                            }

                            appendLog(`[AUTOPILOT OPRAV] ${res.message}`);
                            showToast(String(res.message).replace(/^[✓⚡\s]+/u, ''), 'success');

                            if (userAcknowledgedWhileFixing) {
                                closeCrashModal();
                                setTimeout(() => {
                                    if (sidebarPlayBtn && !sidebarPlayBtn.disabled) {
                                        sidebarPlayBtn.click();
                                    } else if (typeof startLaunch === 'function') {
                                        const targetProfileId = resolveLaunchProfileId();
                                        startLaunch(targetProfileId, null);
                                    }
                                }, 300);
                            }
                        } else {
                            if (repairBanner) {
                                repairBanner.style.background = 'rgba(245, 21, 21, 0.12)';
                                repairBanner.style.border = '1px solid rgba(245, 21, 21, 0.35)';
                                if (repairTitle) {
                                    repairTitle.textContent = 'Opravu se nepodařilo dokončit';
                                    repairTitle.style.color = '#f51515';
                                }
                                if (repairDesc) {
                                    repairDesc.textContent = res?.error || 'Zkontroluj podrobnosti níže nebo otevři report.';
                                    repairDesc.style.color = '#94a3b8';
                                }
                                if (repairIcon) {
                                    repairIcon.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--sm ui-icon-svg--red" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
                                }
                            }
                            if (btnApplyCrashFix) {
                                btnApplyCrashFix.className = 'mc-btn mc-btn-secondary';
                                if (fixTextElem) fixTextElem.innerHTML = '<span>Rozumím (Zavřít)</span>';
                            }
                        }
                    })
                    .catch((err) => {
                        activeCrashFixPromise = null;
                        console.error('Chyba při automatické opravě pádu v pozadí:', err);
                        if (btnApplyCrashFix) {
                            btnApplyCrashFix.className = 'mc-btn mc-btn-secondary';
                            if (fixTextElem) fixTextElem.innerHTML = '<span>Rozumím</span>';
                        }
                    });
            } else {
                if (titleElem) {
                    titleElem.textContent = crashData.title || 'Pád hry';
                    titleElem.style.color = '#f51515';
                }
                if (subElem) {
                    subElem.textContent = `Chyba při běhu (kód: ${crashData.exitCode || 1})`;
                    subElem.style.color = '#94a3b8';
                }
                if (badgeElem) {
                    badgeElem.textContent = `Kód ${crashData.exitCode || 1}`;
                    badgeElem.style.background = '#f51515';
                    badgeElem.style.color = '#ffffff';
                }
                if (headElem) {
                    headElem.textContent = `Příčina: ${crashData.title || 'Neznámá chyba'}`;
                    headElem.style.color = '#f51515';
                }
                if (recElem) {
                    recElem.textContent = crashData.recommendation || '';
                    recElem.style.color = '#0a67e5';
                }
                if (repairBanner) {
                    repairBanner.style.display = 'none';
                }
                if (btnApplyCrashFix) {
                    btnApplyCrashFix.style.display = 'inline-flex';
                    btnApplyCrashFix.className = 'mc-btn mc-btn-primary';
                    if (fixTextElem) fixTextElem.innerHTML = '<span>Rozumím</span>';
                }
            }

            if (btnOpenCrashFullReport) {
                btnOpenCrashFullReport.style.display = crashData.reportPath ? 'inline-flex' : 'none';
            }

            modalCrashAnalyzer.style.display = 'flex';
            appendLog(`[CRASH ANALYZER] ${isAlreadyFixed ? 'Automaticky vyřešeno' : 'Zjištěna příčina pádu'}: ${crashData.title}`);
    }

    if (window.api && window.api.onCrash) {
        window.api.onCrash(handleCrashReportEvent);
    }

    async function processPendingPostLaunchEvents() {
        if (!window.api || typeof window.api.consumePendingPostLaunchEvents !== 'function') return;
        try {
            const pending = await window.api.consumePendingPostLaunchEvents();
            if (!pending) return;
            if (Array.isArray(pending.logs) && pending.logs.length > 0) {
                appendLogsBatch(pending.logs);
            }
            if (pending.exit) {
                handleLaunchExitEvent(pending.exit);
            }
            if (pending.crash) {
                handleCrashReportEvent(pending.crash);
            }
            if (pending.activeTab === 'mods' && typeof switchTab === 'function') {
                switchTab('mods');
                document.getElementById('btnSwitchCatalogMods')?.click();
            }
        } catch (e) {
            console.warn('[HIBERNATE] Chyba při obnově událostí po spuštění:', e);
        }
    }

    if (btnApplyCrashFix) {
        btnApplyCrashFix.addEventListener('click', () => {
            if (activeCrashFixPromise) {
                userAcknowledgedWhileFixing = true;
                showToast('Dokončuji opravu... Hra se za okamžik spustí.', 'info');
                closeCrashModal();
                return;
            }
            const shouldRelaunch = !!(
                currentCrashData?.fixed ||
                currentCrashData?.autoFixed ||
                currentCrashData?.autoFix?.id === 'RELAUNCH_GAME'
            );
            closeCrashModal();
            if (shouldRelaunch) {
                setTimeout(() => {
                    if (sidebarPlayBtn && !sidebarPlayBtn.disabled) {
                        sidebarPlayBtn.click();
                    } else if (typeof startLaunch === 'function') {
                        const targetProfileId = resolveLaunchProfileId();
                        startLaunch(targetProfileId, null);
                    }
                }, 300);
            }
        });
    }

    if (btnOpenCrashFullReport) {
        btnOpenCrashFullReport.addEventListener('click', async () => {
            if (!currentCrashData || !currentCrashData.reportPath) return;
            try {
                await window.api.applyCrashFix({ id: 'OPEN_CRASH_REPORT', reportPath: currentCrashData.reportPath }, currentConfig.activeProfileId);
            } catch (e) {
                showToast('Nelze otevřít report: ' + e.message, 'error');
            }
        });
    }

    // ──────────────────────────────────────────────────────────────
    // Launch Timeline (real phase durations per launch)
    // ──────────────────────────────────────────────────────────────
    // Automatic Mod Bisect (binary search for culprit mod)
    // ──────────────────────────────────────────────────────────────
    const btnStartModBisect = document.getElementById('btnStartModBisect');
    const modBisectBanner = document.getElementById('modBisectBanner');
    const modBisectTitle = document.getElementById('modBisectTitle');
    const modBisectMeta = document.getElementById('modBisectMeta');
    const modBisectActions = document.getElementById('modBisectActions');
    const btnBisectCrashed = document.getElementById('btnBisectCrashed');
    const btnBisectWorked = document.getElementById('btnBisectWorked');
    const btnBisectCancel = document.getElementById('btnBisectCancel');

    function renderModBisectBanner(res) {
        if (!modBisectBanner || !modBisectTitle || !modBisectMeta || !modBisectActions) return;
        modBisectBanner.classList.remove('mod-bisect-bar--found');

        if (!res || (!res.active && res.status !== 'found')) {
            modBisectBanner.style.display = 'none';
            if (btnStartModBisect) {
                btnStartModBisect.querySelector('span').textContent = 'Najít rozbitý mod';
            }
            return;
        }

        modBisectBanner.style.display = '';
        if (res.status === 'found' && res.culprit) {
            modBisectBanner.classList.add('mod-bisect-bar--found');
            modBisectTitle.textContent = `Nalezen viník: ${res.culprit}`;
            modBisectMeta.textContent = `Vypnut · ${res.restoredCount || 0} ostatních modů obnoveno`;
            modBisectActions.style.display = 'none';
            if (btnStartModBisect) {
                btnStartModBisect.querySelector('span').textContent = 'Najít rozbitý mod';
            }
            return;
        }

        modBisectTitle.textContent = `Bisect krok ${res.step} / ~${res.totalEstimatedSteps}`;
        modBisectMeta.textContent = `Testuji ${res.testingCount} z ${res.totalCandidates} modů (${res.disabledCount} dočasně vypnuto)`;
        modBisectActions.style.display = '';
        if (btnStartModBisect) {
            btnStartModBisect.querySelector('span').textContent = 'Pokračovat v bisectu';
        }
    }

    async function refreshModBisectStatus() {
        if (!window.api || typeof window.api.modBisectStatus !== 'function') return null;
        try {
            const pid = typeof resolveLaunchProfileId === 'function' ? resolveLaunchProfileId() : (currentConfig?.activeProfileId || null);
            const res = await window.api.modBisectStatus(pid);
            renderModBisectBanner(res);
            return res;
        } catch (_) {
            return null;
        }
    }

    function relaunchAfterBisectStep() {
        setTimeout(() => {
            if (sidebarPlayBtn && !sidebarPlayBtn.disabled) {
                sidebarPlayBtn.click();
            } else if (typeof startLaunch === 'function') {
                startLaunch(resolveLaunchProfileId(), null);
            }
        }, 250);
    }

    async function handleBisectReport(crashed) {
        if (!window.api || typeof window.api.modBisectReport !== 'function') return;
        const pid = typeof resolveLaunchProfileId === 'function' ? resolveLaunchProfileId() : (currentConfig?.activeProfileId || null);
        try {
            const res = await window.api.modBisectReport(pid, crashed);
            renderModBisectBanner(res);
            if (typeof loadInstalledMods === 'function') loadInstalledMods();
            if (res.status === 'found') {
                showToast(`Nalezen rozbitý mod: ${res.culprit} (automaticky vypnut).`, 'success');
            } else if (res.status === 'clean') {
                showToast('Všechny původní mody byly obnoveny.', 'info');
            } else if (res.active) {
                showToast(`Bisect krok ${res.step}: spouštím test s ${res.testingCount} mody...`, 'info');
                relaunchAfterBisectStep();
            } else if (res.error) {
                showToast(res.error, 'error');
            }
        } catch (e) {
            showToast('Chyba bisectu: ' + e.message, 'error');
        }
    }

    if (btnStartModBisect) {
        btnStartModBisect.addEventListener('click', async () => {
            if (!window.api || typeof window.api.modBisectStart !== 'function') return;
            const pid = typeof resolveLaunchProfileId === 'function' ? resolveLaunchProfileId() : (currentConfig?.activeProfileId || null);
            const existing = await refreshModBisectStatus();
            closeCrashModal();
            if (existing && existing.active) {
                await handleBisectReport(true);
                return;
            }
            try {
                const res = await window.api.modBisectStart(pid);
                renderModBisectBanner(res);
                if (!res || !res.success) {
                    showToast((res && res.error) || 'Bisect nelze spustit.', 'error');
                    return;
                }
                if (typeof loadInstalledMods === 'function') loadInstalledMods();
                if (typeof switchTab === 'function') switchTab('mods');
                showToast(`Bisect spuštěn: testuji ${res.testingCount} z ${res.totalCandidates} modů.`, 'info');
                relaunchAfterBisectStep();
            } catch (e) {
                showToast('Chyba při spouštění bisectu: ' + e.message, 'error');
            }
        });
    }

    if (btnBisectCrashed) {
        btnBisectCrashed.addEventListener('click', () => handleBisectReport(true));
    }
    if (btnBisectWorked) {
        btnBisectWorked.addEventListener('click', () => handleBisectReport(false));
    }
    if (btnBisectCancel) {
        btnBisectCancel.addEventListener('click', async () => {
            if (!window.api || typeof window.api.modBisectCancel !== 'function') return;
            const pid = typeof resolveLaunchProfileId === 'function' ? resolveLaunchProfileId() : (currentConfig?.activeProfileId || null);
            try {
                const res = await window.api.modBisectCancel(pid);
                renderModBisectBanner(res);
                if (typeof loadInstalledMods === 'function') loadInstalledMods();
                showToast(`Bisect zrušen — obnoveno ${res.restoredCount || 0} modů.`, 'info');
            } catch (e) {
                showToast('Chyba při obnově modů: ' + e.message, 'error');
            }
        });
    }

    refreshModBisectStatus();
