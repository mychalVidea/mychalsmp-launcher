/**
 * MYCHAL SMP Launcher - 3D Skin Viewer, 2D Renderer, Mojang Capes & Auth Module
 */

    // ── 3D Skin Viewer (skinview3d) Integration ────────────────────────────
    let activeMojangCapeUrl = null;
    let defaultServerCapeDataUrl = null;
    let isBackEquipmentElytra = false;
    let isFlyingAnimationActive = false;
    let isAutoRotateActive = false;
    let lastLoadedSkinUrl = null;
    let lastLoadedCapeUrl = null;
    let heroSkinNeedsSync = false;
    let characterSkinNeedsSync = false;
    const latestViewerSkinState = { skinUrl: null, capeUrl: undefined, isSlim: false };

    function isTabPaneVisible(tabId) {
        const pane = document.getElementById(`tab-${tabId}`);
        return !!(pane && pane.classList.contains('active'));
    }

    // Smooth return physics & drag controls for hero card
    let heroManualRotY = 0;
    let heroManualRotX = 0;
    let heroDragVelocityY = 0;
    let heroDragVelocityX = 0;
    let isDraggingHero = false;
    let lastDragPointerX = 0;
    let lastDragPointerY = 0;
    let startDragPointerX = 0;
    let startDragPointerY = 0;

    // Head tracking & curiosity tilt physics (cursor and button hover)
    let targetHeroHeadLookX = 0;
    let targetHeroHeadLookY = 0;
    let currentHeroHeadLookX = 0;
    let currentHeroHeadLookY = 0;
    let targetHeroCuriosityTilt = 0;
    let currentHeroCuriosityTilt = 0;
    let heroCuriosityVelocity = 0;
    let isHeroHoverTrackingActive = false;

    // Greeting wave physics: waves automatically 2s after startup or on click / tray restore
    let heroWaveStartTime = Date.now() + 2000;
    let heroWaveDuration = 2400;
    let isQuickWave = false;
    let lastHeroWaveTime = Date.now() + 2000;
    const HERO_WAVE_COOLDOWN_MS = 30000; // 30s cooldown mezi máváním

    function triggerHeroWave(isQuick = false, force = false) {
        const now = Date.now();
        // Pokud od posledního mávnutí neuplynulo alespoň 30 sekund, ignorujeme
        if (!force && (now - lastHeroWaveTime < HERO_WAVE_COOLDOWN_MS)) {
            return;
        }
        lastHeroWaveTime = now;
        isQuickWave = !!isQuick;
        heroWaveDuration = isQuick ? 1200 : 2400;
        heroWaveStartTime = now;
    }

    // Minecraft click punch physics (panáček hitne jako by klikal na tlačítko)
    let heroPunchStartTime = 0;
    const HERO_PUNCH_DURATION = 240;

    function triggerHeroPunch() {
        heroPunchStartTime = Date.now();
    }

    // Launch excitement & celebration spin physics
    let isHeroLaunchSpinning = false;
    let heroSpinAngle = 0;
    let heroCelebrationWeight = 0;

    function setHeroLaunchCelebration(active) {
        isHeroLaunchSpinning = !!active;
        if (!active) {
            heroCelebrationWeight = 0;
            heroSpinAngle = 0;
            if (heroSkinViewer && heroSkinViewer.playerObject) {
                heroSkinViewer.playerObject.position.y = -1;
            }
        } else {
            heroSpinAngle = 0;
        }
    }

    function cancelHeroReturn() {
        // Safe no-op retained for API compatibility
    }

    function scheduleHeroReturn() {
        // Safe no-op retained for API compatibility
    }

    // ── Noční podřimování (Dozing off / Sleepy head-droop & startled wake-up) ───
    let lastHeroUserActivityTime = Date.now();
    let heroSleepWeight = 0;
    let heroSleepCycleStart = Date.now();
    let isForcedSleepTest = false; // Dev/test toggle via window.testHeroSleep()

    // ── Dlouhodobý idle stav (Klepání nohama v 5m, sezení v 10m) ────────────────
    let heroSitWeight = 0;
    let heroLegShakeWeight = 0;
    let isForcedSitTest = false;
    let isForcedShakeTest = false;

    window.testHeroSleep = function (enable = true) {
        isForcedSleepTest = !!enable;
        if (enable) {
            lastHeroUserActivityTime = 0; // Ihned vstoupit do idle režimu
            heroSleepCycleStart = Date.now();
        }
        console.log(`[Hero] Noční podřimování test mód: ${isForcedSleepTest ? 'AKTIVNÍ' : 'VYPNUTO'}`);
    };

    window.testHeroIdleTime = function (minutes = 10) {
        lastHeroUserActivityTime = Date.now() - (minutes * 60 * 1000);
        isForcedSitTest = false;
        isForcedShakeTest = false;
        console.log(`[Hero] Nastaven idle čas: ${minutes} minut. (Aktuální stav: ${minutes >= 10 ? 'SEDÍ' : (minutes >= 5 ? 'KLEPE NOHAMA' : 'STOJÍ')})`);
    };

    window.testHeroSit = function (enable = true) {
        isForcedSitTest = !!enable;
        if (enable) isForcedShakeTest = false;
        console.log(`[Hero] Testovací režim sedu: ${isForcedSitTest ? 'AKTIVNÍ (sedí)' : 'VYPNUT'}`);
    };

    window.testHeroShake = function (enable = true) {
        isForcedShakeTest = !!enable;
        if (enable) isForcedSitTest = false;
        console.log(`[Hero] Testovací režim klepání nohama: ${isForcedShakeTest ? 'AKTIVNÍ' : 'VYPNUT'}`);
    };

    /**
     * Plynulé sledování kurzoru a tlačítek:
     * Postava reaguje POUZE HLAVOU – tělo se natáčí organicky v idle pohybu nebo tažením myší.
     */
    function setupHeroInteractiveHoverTracking() {
        if (isHeroHoverTrackingActive) return;
        isHeroHoverTrackingActive = true;

        const markHeroActivity = () => {
            lastHeroUserActivityTime = Date.now();
        };

        // Cache pro geometrii plátna hlavy postavy – zabraňuje nuceným synchronous layout reflows (layout thrashing)
        let cachedCanvasRect = null;
        let lastRectUpdate = 0;
        let cachedHeadCenterX = 0;
        let cachedHeadCenterY = 0;
        let cachedWinW = Math.max(window.innerWidth, 800);
        let cachedWinH = Math.max(window.innerHeight, 600);

        function refreshCanvasMetrics(force = false) {
            const now = performance.now();
            if (force || !cachedCanvasRect || (now - lastRectUpdate > 1000)) {
                const canvas = document.getElementById('heroSkinCanvas3D');
                if (canvas) {
                    cachedCanvasRect = canvas.getBoundingClientRect();
                    cachedHeadCenterX = cachedCanvasRect.left + cachedCanvasRect.width / 2;
                    cachedHeadCenterY = cachedCanvasRect.top + cachedCanvasRect.height * 0.28;
                    cachedWinW = Math.max(window.innerWidth, 800);
                    cachedWinH = Math.max(window.innerHeight, 600);
                    lastRectUpdate = now;
                }
            }
        }

        window.addEventListener('pointerdown', markHeroActivity, { passive: true });
        window.addEventListener('keydown', markHeroActivity, { passive: true });
        window.addEventListener('wheel', markHeroActivity, { passive: true });
        window.addEventListener('focus', () => { markHeroActivity(); refreshCanvasMetrics(true); }, { passive: true });
        window.addEventListener('resize', () => { markHeroActivity(); refreshCanvasMetrics(true); }, { passive: true });

        let pendingHoverRaf = 0;
        let lastPointerSample = null;

        const processPointerHoverSample = () => {
            pendingHoverRaf = 0;
            const sample = lastPointerSample;
            if (!sample) return;

            const canvas = document.getElementById('heroSkinCanvas3D');
            if (!canvas || canvas.offsetParent === null) return;

            refreshCanvasMetrics(false);
            if (!cachedCanvasRect || cachedCanvasRect.width <= 0 || cachedCanvasRect.height <= 0) return;

            const headCenterX = cachedHeadCenterX;
            const headCenterY = cachedHeadCenterY;
            const dx = sample.clientX - headCenterX;
            const dy = sample.clientY - headCenterY;

            const winW = cachedWinW;
            const winH = cachedWinH;

            const normX = Math.max(-1, Math.min(1, dx / (winW * 0.45)));
            const normY = Math.max(-1, Math.min(1, dy / (winH * 0.45)));

            const targetEl = sample.target instanceof Element ? sample.target : null;

            // 1. Zvláštní chování pro tlačítka "Hrát" a postavičku (organický jemný náklon hlavy)
            const playBtn = targetEl?.closest?.('.btn-launch-profile, #sidebarPlayBtn, .btn-quick-join, .btn-morph-join, .btn-install-v');
            const heroCanvas = targetEl?.closest?.('#heroSkinWrapper, #heroSkinCanvas3D, #stageNickPill');

            if (playBtn) {
                const btnRect = playBtn.getBoundingClientRect();
                const btnCenterX = btnRect.left + btnRect.width / 2;
                const btnCenterY = btnRect.top + btnRect.height / 2;
                const btnDx = btnCenterX - headCenterX;
                const btnDy = btnCenterY - headCenterY;

                const normBtnX = Math.max(-1, Math.min(1, btnDx / (winW * 0.45)));
                const normBtnY = Math.max(-1, Math.min(1, btnDy / (winH * 0.45)));

                targetHeroHeadLookY = normBtnX * 0.35;
                targetHeroHeadLookX = normBtnY * 0.20;

                // Velmi jemný a přirozený zvědavý náklon hlavy
                targetHeroCuriosityTilt = (btnCenterX >= headCenterX ? 0.08 : -0.08);
            } else if (heroCanvas) {
                // Přímé najetí myši na samotnou postavičku – plynulý pohled bez skákání a s jemným, přirozeným náklonem
                targetHeroHeadLookX = normY * 0.12 - 0.02;
                targetHeroHeadLookY = normX * 0.16;
                targetHeroCuriosityTilt = (dx >= 0 ? 0.04 : -0.04);
            } else {
                targetHeroCuriosityTilt = 0;
                // Běžné sledování kurzoru
                const isInteractive = !!targetEl?.closest?.('button, .mc-btn, .profile-row-card, .sidebar-nav-item, .dash-action-chip, .stage-nick-pill, .control-field');
                const focusMultiplier = isInteractive ? 1.08 : 1.0;

                targetHeroHeadLookY = normX * 0.28 * focusMultiplier;
                targetHeroHeadLookX = normY * 0.16 * focusMultiplier;
            }
        };

        window.addEventListener('pointermove', (e) => {
            markHeroActivity();
            lastPointerSample = { clientX: e.clientX, clientY: e.clientY, target: e.target };
            if (!pendingHoverRaf) {
                pendingHoverRaf = requestAnimationFrame(processPointerHoverSample);
            }
        }, { passive: true });

        // Okamžitá reakce na najetí myši na tlačítko Hrát nebo postavičku i bez pohybu myši (jemné, decentní)
        document.addEventListener('pointerover', (e) => {
            const playBtn = e.target?.closest?.('.btn-launch-profile, #sidebarPlayBtn, .btn-quick-join, .btn-morph-join, .btn-install-v');
            if (playBtn) {
                refreshCanvasMetrics(false);
                if (cachedCanvasRect) {
                    const btnRect = playBtn.getBoundingClientRect();
                    const btnCenterX = btnRect.left + btnRect.width / 2;
                    targetHeroCuriosityTilt = (btnCenterX >= cachedHeadCenterX ? 0.08 : -0.08);
                }
            } else if (e.target?.closest?.('#heroSkinWrapper, #heroSkinCanvas3D, #stageNickPill')) {
                targetHeroCuriosityTilt = 0.04;
            }
        }, { passive: true });

        document.addEventListener('pointerout', (e) => {
            if (e.target?.closest?.('.btn-launch-profile, #sidebarPlayBtn, .btn-quick-join, .btn-morph-join, .btn-install-v, #heroSkinWrapper, #heroSkinCanvas3D, #stageNickPill')) {
                targetHeroCuriosityTilt = 0;
            }
        }, { passive: true });

        // Návrat do klidového pohledu při opuštění okna
        document.addEventListener('pointerleave', () => {
            targetHeroHeadLookX = 0;
            targetHeroHeadLookY = 0;
            targetHeroCuriosityTilt = 0;
        });

        window.addEventListener('blur', () => {
            targetHeroHeadLookX = 0;
            targetHeroHeadLookY = 0;
            targetHeroCuriosityTilt = 0;
        });

        // Pozn.: Obnovení z lišty a mávnutí je řízeno přes resumeLauncherBackgroundActivity()

        // Úder / Minecraft punch swing při kliknutí na jakékoliv tlačítko v launcheru
        document.addEventListener('pointerdown', (e) => {
            if (e.target && !e.target.closest('#heroSkinCanvas3D') && e.target.closest('button, .mc-btn, .sidebar-nav-item, .dash-action-chip, .stage-nick-pill, .profile-row-card, .btn, .icon-btn, .tab-btn, [role="button"], a.btn-primary, .control-field, .action-btn')) {
                triggerHeroPunch();
            }
        }, { passive: true });
    }

    /**
     * Výchozí stav pláště: žádný plášť (hráč začíná vždy s čistým vzhledem bez vnuceného pláště).
     */
    function getDefaultServerCapeUrl() {
        return null;
    }

    let lastDrawnSkin2DKey = '';
    let mojangProfileFetchPromise = null;
    let mojangProfileFetchAccountKey = null;
    let lastMojangProfileCache = { accountKey: null, fetchedAt: 0, res: null };
    let lastRenderedCapesSignature = '';
    const CAPE_PREVIEW_DWELL_MS = 100;
    const CAPE_PREVIEW_LEAVE_GRACE_MS = 120;
    const CAPE_PREVIEW_TURN_MS = 420;
    let capePreviewHoverTimer = null;
    let capePreviewLeaveTimer = null;
    let capePreviewTurnRaf = null;
    let capePreviewActive = false;
    let capePreviewSavedYaw = 0;
    let capePreviewSavedBadgeVisible = false;
    let capePreviewSavedBadgeText = '';

    function getCharacterBackFacingYaw() {
        if (!skinViewer || !skinViewer.camera) return Math.PI;
        return Math.atan2(skinViewer.camera.position.x, skinViewer.camera.position.z) + Math.PI;
    }

    function normalizeShortestAngleDelta(fromRad, toRad) {
        let delta = (toRad - fromRad) % (Math.PI * 2);
        if (delta > Math.PI) delta -= Math.PI * 2;
        if (delta < -Math.PI) delta += Math.PI * 2;
        return delta;
    }

    function animateCharacterViewerYaw(targetYaw, durationMs = CAPE_PREVIEW_TURN_MS, onComplete = null) {
        if (capePreviewTurnRaf) {
            window.cancelAnimationFrame(capePreviewTurnRaf);
            capePreviewTurnRaf = null;
        }
        if (!skinViewer || skinViewer._disposed || !skinViewer.playerWrapper) {
            if (typeof onComplete === 'function') onComplete();
            return;
        }
        const startYaw = skinViewer.playerWrapper.rotation.y || 0;
        const delta = normalizeShortestAngleDelta(startYaw, targetYaw);
        if (Math.abs(delta) < 0.004) {
            skinViewer.playerWrapper.rotation.y = targetYaw;
            try { skinViewer.render(); } catch (_) { }
            if (typeof onComplete === 'function') onComplete();
            return;
        }
        const startTime = performance.now();
        const step = (now) => {
            if (!skinViewer || skinViewer._disposed || !skinViewer.playerWrapper) {
                capePreviewTurnRaf = null;
                return;
            }
            const t = Math.min(1, Math.max(0, (now - startTime) / durationMs));
            const eased = 1 - Math.pow(1 - t, 4); // Apple spring-out curve
            skinViewer.playerWrapper.rotation.y = startYaw + delta * eased;
            try { skinViewer.render(); } catch (_) { }
            if (t < 1) {
                capePreviewTurnRaf = window.requestAnimationFrame(step);
            } else {
                capePreviewTurnRaf = null;
                if (typeof onComplete === 'function') onComplete();
            }
        };
        capePreviewTurnRaf = window.requestAnimationFrame(step);
    }

    function resetCapePreviewState(immediate = false) {
        if (capePreviewHoverTimer) {
            clearTimeout(capePreviewHoverTimer);
            capePreviewHoverTimer = null;
        }
        if (capePreviewLeaveTimer) {
            clearTimeout(capePreviewLeaveTimer);
            capePreviewLeaveTimer = null;
        }
        if (!capePreviewActive) {
            if (immediate && capePreviewTurnRaf) {
                window.cancelAnimationFrame(capePreviewTurnRaf);
                capePreviewTurnRaf = null;
            }
            return;
        }
        capePreviewActive = false;

        const equippedBadge = document.getElementById('equippedCapeBadge');
        const equippedName = document.getElementById('equippedCapeName');
        if (equippedBadge && equippedName) {
            equippedBadge.style.display = capePreviewSavedBadgeVisible ? 'block' : 'none';
            equippedName.textContent = capePreviewSavedBadgeText;
        }

        if (skinViewer && !skinViewer._disposed) {
            applySkinAndCapeToViewer(skinViewer, {
                capeUrl: activeMojangCapeUrl || null,
                backEquipment: isBackEquipmentElytra ? 'elytra' : 'cape'
            });
            if (immediate) {
                if (capePreviewTurnRaf) {
                    window.cancelAnimationFrame(capePreviewTurnRaf);
                    capePreviewTurnRaf = null;
                }
                if (skinViewer.playerWrapper) {
                    skinViewer.playerWrapper.rotation.y = capePreviewSavedYaw;
                }
                skinViewer.autoRotate = isAutoRotateActive;
                try { skinViewer.render(); } catch (_) { }
            } else {
                animateCharacterViewerYaw(capePreviewSavedYaw, CAPE_PREVIEW_TURN_MS, () => {
                    if (skinViewer && !skinViewer._disposed && !capePreviewActive) {
                        skinViewer.autoRotate = isAutoRotateActive;
                    }
                });
            }
        }
    }

    function startCapePreview(cape) {
        if (capePreviewLeaveTimer) {
            clearTimeout(capePreviewLeaveTimer);
            capePreviewLeaveTimer = null;
        }
        if (!cape || !cape.url || !skinViewer || skinViewer._disposed || !isTabPaneVisible('character')) {
            return;
        }
        const equippedBadge = document.getElementById('equippedCapeBadge');
        const equippedName = document.getElementById('equippedCapeName');
        if (!capePreviewActive) {
            capePreviewSavedYaw = skinViewer.playerWrapper ? (skinViewer.playerWrapper.rotation.y || 0) : 0;
            capePreviewSavedBadgeVisible = !!(equippedBadge && equippedBadge.style.display !== 'none');
            capePreviewSavedBadgeText = equippedName ? (equippedName.textContent || '') : '';
            capePreviewActive = true;
            skinViewer.autoRotate = false;
        }
        applySkinAndCapeToViewer(skinViewer, {
            capeUrl: cape.url,
            backEquipment: 'cape'
        });
        if (equippedBadge && equippedName) {
            equippedBadge.style.display = 'block';
            equippedName.textContent = cape.alias || 'Plášť';
        }
        animateCharacterViewerYaw(getCharacterBackFacingYaw(), CAPE_PREVIEW_TURN_MS);
    }
    const MOJANG_PROFILE_CACHE_TTL_MS = 60000;

    // 🛡️ Globální pojistka smyčky pro skinview3d: zamezuje duplicitním requestAnimationFrame smyčkám a odemyká plný 60-240 FPS render
    function ensureSkinViewerLoopGuarded() {
        if (window.skinview3d && window.skinview3d.SkinViewer && !window.skinview3d.SkinViewer._loopGuarded) {
            window.skinview3d.SkinViewer._loopGuarded = true;
            const proto = window.skinview3d.SkinViewer.prototype;
            const decodedSkinImageCache = new Map();
            window._clearSkinTextureCache = () => {
                decodedSkinImageCache.clear();
                lastDrawnSkin2DKey = '';
                mojangProfileFetchPromise = null;
                lastMojangProfileCache = { accountKey: null, fetchedAt: 0, res: null };
                lastRenderedCapesSignature = '';
                [skinViewer, heroSkinViewer].forEach(v => {
                    if (v) {
                        v._appliedSkinUrl = undefined;
                        v._appliedCapeUrl = undefined;
                    }
                });
            };
            const preloadSkinImage = (src) => {
                const canCache = /^https?:/i.test(src);
                if (canCache && decodedSkinImageCache.has(src)) {
                    const cachedImg = decodedSkinImageCache.get(src);
                    if (cachedImg && cachedImg.complete && cachedImg.naturalWidth > 0) {
                        return Promise.resolve(cachedImg);
                    }
                    decodedSkinImageCache.delete(src);
                }
                return new Promise((resolve, reject) => {
                    const img = document.createElement('img');
                    if (/^https?:/i.test(src)) img.crossOrigin = 'anonymous';
                    img.onload = () => {
                        if (canCache && img.naturalWidth > 0) {
                            if (decodedSkinImageCache.size >= 24) {
                                const firstKey = decodedSkinImageCache.keys().next().value;
                                if (firstKey !== undefined) decodedSkinImageCache.delete(firstKey);
                            }
                            decodedSkinImageCache.set(src, img);
                        }
                        resolve(img);
                    };
                    img.onerror = (err) => {
                        decodedSkinImageCache.delete(src);
                        reject(err || new Error(`Failed to load texture: ${src}`));
                    };
                    img.src = src;
                });
            };
            const origDraw = proto.draw;
            proto.draw = function () {
                if (this._disposed || this._renderPaused) return;
                if (document.body.classList.contains('app-in-tray-paused')) return;
                const pane = this.canvas ? this.canvas.closest('.tab-pane') : null;
                if (pane && !pane.classList.contains('active')) return;

                if (this.animationID !== null) {
                    window.cancelAnimationFrame(this.animationID);
                    this.animationID = null;
                }
                origDraw.call(this);
            };
            const origRender = proto.render;
            proto.render = function () {
                if (this._disposed || this._renderPaused) return;
                if (document.body.classList.contains('app-in-tray-paused')) return;
                const pane = this.canvas ? this.canvas.closest('.tab-pane') : null;
                if (pane && !pane.classList.contains('active')) return;
                // Direct default-framebuffer render with srgb-linear bypasses EffectComposer offscreen FBO/DepthTexture corruption on WebKitGTK
                // while preventing double LinearTosRGB gamma lift on already-sRGB skin textures.
                if (this.renderer && this.scene && this.camera) {
                    if (this.renderer.outputColorSpace !== 'srgb-linear') {
                        this.renderer.outputColorSpace = 'srgb-linear';
                    }
                    this.renderer.render(this.scene, this.camera);
                    return;
                }
                origRender.call(this);
            };
            ['recreateSkinTexture', 'recreateCapeTexture', 'recreateEarsTexture', 'resetSkin', 'resetCape', 'resetEars'].forEach((methodName) => {
                const origMethod = proto[methodName];
                if (typeof origMethod === 'function') {
                    proto[methodName] = function () {
                        const res = origMethod.apply(this, arguments);
                        syncSkinViewerEmissiveMaps(this);
                        return res;
                    };
                }
            });
            const origLoadSkin = proto.loadSkin;
            proto.loadSkin = function (source, options = {}) {
                if (this._disposed) return Promise.resolve();
                if (source === null || source === undefined || source === '') {
                    return Promise.resolve();
                }
                if (typeof source === 'string') {
                    const url = toAssetSafeUrl(source);
                    if (!url) return Promise.resolve();
                    const reqToken = (this._skinReqToken || 0) + 1;
                    this._skinReqToken = reqToken;
                    return preloadSkinImage(url).then((img) => {
                        if (this._disposed || reqToken !== this._skinReqToken) return;
                        const res = origLoadSkin.call(this, img, options);
                        if (this.playerObject) {
                            this.playerObject.visible = true;
                            if (this.playerObject.skin) {
                                this.playerObject.skin.visible = true;
                            }
                        }
                        syncSkinViewerEmissiveMaps(this);
                        try { this.render(); } catch (_) { }
                        return res;
                    });
                }
                this._skinReqToken = (this._skinReqToken || 0) + 1;
                const res = origLoadSkin.call(this, source, options);
                if (this.playerObject) {
                    this.playerObject.visible = true;
                    if (this.playerObject.skin) {
                        this.playerObject.skin.visible = true;
                    }
                }
                syncSkinViewerEmissiveMaps(this);
                return Promise.resolve(res);
            };
            const origLoadCape = proto.loadCape;
            proto.loadCape = function (source, options = {}) {
                if (this._disposed) return Promise.resolve();
                if (source === null || source === undefined || source === '') {
                    this._capeReqToken = (this._capeReqToken || 0) + 1;
                    const res = origLoadCape.call(this, null, options);
                    syncSkinViewerEmissiveMaps(this);
                    return res;
                }
                if (typeof source === 'string') {
                    const url = toAssetSafeUrl(source);
                    if (!url) {
                        this._capeReqToken = (this._capeReqToken || 0) + 1;
                        const res = origLoadCape.call(this, null, options);
                        syncSkinViewerEmissiveMaps(this);
                        return res;
                    }
                    const reqToken = (this._capeReqToken || 0) + 1;
                    this._capeReqToken = reqToken;
                    return preloadSkinImage(url).then((img) => {
                        if (this._disposed || reqToken !== this._capeReqToken) return;
                        const res = origLoadCape.call(this, img, options);
                        syncSkinViewerEmissiveMaps(this);
                        try { this.render(); } catch (_) { }
                        return res;
                    });
                }
                this._capeReqToken = (this._capeReqToken || 0) + 1;
                const res = origLoadCape.call(this, source, options);
                syncSkinViewerEmissiveMaps(this);
                return Promise.resolve(res);
            };
        }
    }

    /**
     * Inteligentní animace hlavní postavy na dashboardu:
     * 1. Organické vlnění pláště ve větru.
     * 2. Přirozené střídání poloh těla (plynulé jemné natáčení doleva a doprava).
     * 3. Fyzikální momentum (dojezd) při rotaci myší a hladké vracení zpět.
     * 4. Hlava neustále plynule sleduje kurzor (kompenzuje natočení těla).
     */
    function createHeroIdleAnimation() {
        if (!window.skinview3d) return null;
        ensureSkinViewerLoopGuarded();
        try {
            class HeroIdleAnimation extends window.skinview3d.IdleAnimation {
                constructor() {
                    super();
                    this.lastFrameTime = performance.now();
                }
                animate(player) {
                    super.animate(player);
                    const perfNow = performance.now();
                    const rawDt = (perfNow - (this.lastFrameTime || perfNow)) / 1000;
                    this.lastFrameTime = perfNow;
                    const dt = (rawDt > 0 && rawDt < 0.2) ? Math.min(rawDt, 0.05) : 0.016;
                    const t = this.progress * 3;
                    const now = Date.now();

                    // 1. Organické vlnění pláště ve větru (s přirozeným splýváním za postavou při sedu)
                    if (player && player.cape) {
                        const baseCapeX = 0.28 + 0.11 * Math.sin(t) + 0.04 * Math.sin(t * 2.3);
                        const sitCapeX = 0.72 + 0.03 * Math.sin(t * 0.8);
                        player.cape.rotation.x = baseCapeX * (1 - heroSitWeight) + sitCapeX * heroSitWeight;
                        player.cape.rotation.z = (0.04 * Math.sin(t * 0.9)) * (1 - heroSitWeight);
                        player.cape.rotation.y = Math.PI + 0.02 * Math.cos(t * 1.1);
                    }

                    if (!heroSkinViewer) return;

                    // ── A. SPOUŠTĚNÍ HRY (KLIDNÉ, PLYNULÉ OSLAVNÉ ROZTÁČENÍ) ─────────────────
                    const targetCelebWeight = isHeroLaunchSpinning ? 1.0 : 0.0;
                    heroCelebrationWeight += (targetCelebWeight - heroCelebrationWeight) * Math.min(1.0, dt * 7.0);
                    if (Math.abs(heroCelebrationWeight) < 0.001) heroCelebrationWeight = 0;

                    if (heroCelebrationWeight > 0.001) {
                        // Klidné, přirozené točení nezávislé na obnovovací frekvenci monitoru (1 otáčka za ~4.5 s)
                        const spinSpeedRadPerSec = 1.35;
                        heroSpinAngle = (heroSpinAngle + spinSpeedRadPerSec * dt * heroCelebrationWeight) % (Math.PI * 2);
                    } else {
                        heroSpinAngle = 0;
                    }

                    // ── B. DLOUHODOBÁ NEČINNOST (5 min klepání nohou, 10 min sed a čekání) ────
                    const idleElapsed = isForcedSitTest
                        ? 600000
                        : (isForcedShakeTest ? 330000 : (now - lastHeroUserActivityTime));

                    const isIdlePhase5Min = idleElapsed >= (5 * 60 * 1000) && idleElapsed < (10 * 60 * 1000);
                    const isIdlePhase10Min = idleElapsed >= (10 * 60 * 1000);

                    // 1. Plynulý přechod do sedící pózy po 10 minutách nečinnosti
                    const targetSitWeight = (!isDraggingHero && !isHeroLaunchSpinning && isIdlePhase10Min) ? 1.0 : 0.0;
                    const sitLerpSpeed = targetSitWeight > heroSitWeight ? Math.min(1.0, dt * 2.2) : Math.min(1.0, dt * 5.5);
                    heroSitWeight += (targetSitWeight - heroSitWeight) * sitLerpSpeed;
                    if (Math.abs(heroSitWeight) < 0.001) heroSitWeight = 0;

                    // 2. Periodické klepání nohou (restless foot tapping) od 5. do 10. minuty
                    let targetShakeWeight = 0.0;
                    if (!isDraggingHero && !isHeroLaunchSpinning && isIdlePhase5Min && heroSitWeight < 0.05) {
                        const SHAKE_PERIOD = 11000; // 11s cyklus
                        const SHAKE_BURST = 4200;  // 4.2s klepání
                        const shakeCycleTime = (now % SHAKE_PERIOD);
                        if (shakeCycleTime < SHAKE_BURST) {
                            const pBurst = shakeCycleTime / SHAKE_BURST;
                            targetShakeWeight = Math.sin(pBurst * Math.PI); // 0 -> 1 -> 0
                        }
                    }
                    const shakeLerpSpeed = Math.min(1.0, dt * 8.0);
                    heroLegShakeWeight += (targetShakeWeight - heroLegShakeWeight) * shakeLerpSpeed;
                    if (Math.abs(heroLegShakeWeight) < 0.001) heroLegShakeWeight = 0;

                    // ── C. NOČNÍ PODŘIMOVÁNÍ (Podle reálného času po 23:00 / v noci v nečinnosti) ──
                    const currentHour = new Date().getHours();
                    // V noci (od 22:00 do 06:00 ráno nebo testovací režim)
                    const isNightTime = (currentHour >= 22 || currentHour < 6) || isForcedSleepTest;
                    const isUserIdle = (now - lastHeroUserActivityTime > 6500) && !isDraggingHero && !isHeroLaunchSpinning && (heroCelebrationWeight === 0) && (heroSitWeight === 0);
                    const targetSleepWeight = (isNightTime && isUserIdle) ? 1.0 : 0.0;

                    // Hladký náběh do dřímání a rychlé probuzení při aktivitě uživatele
                    const sleepLerpRate = targetSleepWeight > heroSleepWeight ? Math.min(1.0, dt * 1.6) : Math.min(1.0, dt * 6.0);
                    heroSleepWeight += (targetSleepWeight - heroSleepWeight) * sleepLerpRate;
                    if (Math.abs(heroSleepWeight) < 0.001) heroSleepWeight = 0;

                    let sleepHeadPitch = 0;
                    let sleepHeadYaw = 0;
                    let sleepHeadRoll = 0;
                    let sleepTorsoPitch = 0;

                    if (heroSleepWeight > 0.001) {
                        const SLEEP_CYCLE_MS = 14000; // 14s cyklus podřimování
                        const cycleTime = (now - heroSleepCycleStart) % SLEEP_CYCLE_MS;

                        // 1. FÁZE (0 až 6800 ms): Pomalé, bezvládné klesání hlavy a trupu (těžká víčka)
                        if (cycleTime < 6800) {
                            const p = cycleTime / 6800;
                            const droop = Math.pow(p, 1.7);
                            const sleepBreathing = Math.sin(p * Math.PI * 4) * 0.022;

                            sleepHeadPitch = (droop * 0.55) + sleepBreathing;
                            sleepHeadRoll = droop * 0.12;
                            sleepTorsoPitch = droop * 0.07;
                        }
                        // 2. FÁZE (6800 až 7350 ms): STARTLE & JOLT! (Prudké leknutí a trhnutí hlavy zpět nahoru!)
                        else if (cycleTime < 7350) {
                            const joltPhase = (cycleTime - 6800) / 550;
                            if (joltPhase < 0.32) {
                                const snapNorm = joltPhase / 0.32;
                                sleepHeadPitch = 0.55 + (-0.15 - 0.55) * Math.sin(snapNorm * Math.PI * 0.5);
                                sleepHeadRoll = 0.12 * (1 - snapNorm);
                                sleepTorsoPitch = 0.07 * (1 - snapNorm);
                            } else {
                                const settleNorm = (joltPhase - 0.32) / 0.68;
                                sleepHeadPitch = -0.15 * (1 - Math.sin(settleNorm * Math.PI * 0.5));
                                sleepHeadYaw = Math.sin(settleNorm * Math.PI * 2) * 0.14;
                                sleepHeadRoll = 0;
                                sleepTorsoPitch = 0;
                            }
                        }
                        // 3. FÁZE (7350 až 14000 ms): Probuzený stav a snaha vydržet vzhůru
                        else {
                            const awakeElapsed = cycleTime - 7350;
                            const settleDamp = Math.max(0, 1 - (awakeElapsed / 2000));
                            sleepHeadYaw = Math.sin(awakeElapsed * 0.0035) * 0.04 * settleDamp;
                            sleepHeadPitch = 0;
                            sleepHeadRoll = 0;
                            sleepTorsoPitch = 0;
                        }
                    }

                    // 2. Přirozené střídání poloh těla: jemné organické dýchání a natáčení
                    const idleBodyYaw = Math.sin(t * 0.24) * 0.14 + Math.sin(t * 0.12) * 0.04;

                    // 3. Fyzika rotace tažením myší (momentum dojezd + hladké přirozené vracení zpět)
                    if (!isDraggingHero) {
                        const friction = Math.pow(0.88, dt * 60);
                        if (Math.abs(heroDragVelocityY) > 0.0001) {
                            heroManualRotY += heroDragVelocityY;
                            heroDragVelocityY *= friction;
                        } else {
                            heroDragVelocityY = 0;
                        }
                        if (Math.abs(heroDragVelocityX) > 0.0001) {
                            heroManualRotX += heroDragVelocityX;
                            heroDragVelocityX *= friction;
                        } else {
                            heroDragVelocityX = 0;
                        }

                        const twoPi = Math.PI * 2;
                        const targetFrontAngle = Math.round(heroManualRotY / twoPi) * twoPi;
                        const diffY = targetFrontAngle - heroManualRotY;

                        if (Math.abs(diffY) > 0.001) {
                            const returnRate = 1 - Math.pow(0.045, dt);
                            heroManualRotY += diffY * returnRate;
                        } else {
                            heroManualRotY = 0;
                        }

                        if (Math.abs(heroManualRotX) > 0.001) {
                            const returnRateX = 1 - Math.pow(0.045, dt);
                            heroManualRotX += (0 - heroManualRotX) * returnRateX;
                        } else {
                            heroManualRotX = 0;
                        }
                    }

                    // Celková rotace těla: kombinuje idle vlnění, točení při spuštění a ruční manipulaci myší
                    const totalBodyYaw = (idleBodyYaw * (1 - heroCelebrationWeight)) + (heroSpinAngle * heroCelebrationWeight) + heroManualRotY;
                    const totalBodyPitch = heroManualRotX;

                    heroSkinViewer.playerWrapper.rotation.y = totalBodyYaw;
                    heroSkinViewer.playerWrapper.rotation.x = totalBodyPitch;
                    heroSkinViewer.playerWrapper.rotation.z = 0;

                    // 4. Přátelské zamávání rukou (2s po zapnutí nebo po obnovení z traye)
                    let waveWeight = 0;
                    const duration = heroWaveDuration || 2400;
                    if (now >= heroWaveStartTime && now <= heroWaveStartTime + duration) {
                        const elapsed = now - heroWaveStartTime;
                        const p = elapsed / duration;
                        if (p < 0.18) {
                            waveWeight = 0.5 - 0.5 * Math.cos((p / 0.18) * Math.PI);
                        } else if (p > 0.82) {
                            waveWeight = 0.5 + 0.5 * Math.cos(((p - 0.82) / 0.18) * Math.PI);
                        } else {
                            waveWeight = 1.0;
                        }
                    }

                    // 5. Minecraft Punch Hit swing (při kliknutí na jakékoliv tlačítko v launcheru)
                    let punchWeight = 0;
                    if (heroPunchStartTime > 0 && now <= heroPunchStartTime + HERO_PUNCH_DURATION) {
                        const p = (now - heroPunchStartTime) / HERO_PUNCH_DURATION;
                        punchWeight = Math.sin(p * Math.PI);
                    }

                    // 6. Fyzika a rotace končetin (paže i nohy): Plynulý přechod do sedu i klepání
                    if (player && player.skin) {
                        // Čisté základní klidové rotace v Minecraftu (přirozené dýchání podél těla)
                        const baseLeftRotX = Math.sin(t * 0.8) * 0.05;
                        const baseLeftRotY = 0;
                        const baseLeftRotZ = 0.06;

                        const baseRightRotX = -Math.sin(t * 0.8) * 0.05;
                        const baseRightRotY = 0;
                        const baseRightRotZ = -0.06;

                        // Ruce v sedě přirozeně spočívají na stehnech / klíně
                        const sitArmX = -0.42;
                        const sitLeftArmY = 0.16;
                        const sitLeftArmZ = 0.12;
                        const sitRightArmY = -0.16;
                        const sitRightArmZ = -0.12;

                        // LEVÁ RUKA
                        if (player.skin.leftArm) {
                            let targetLeftRotX = baseLeftRotX;
                            let targetLeftRotY = baseLeftRotY;
                            let targetLeftRotZ = baseLeftRotZ;

                            if (heroCelebrationWeight > 0.0001) {
                                const celebLeftX = -2.68 + Math.sin(t * 6) * 0.08;
                                const celebLeftZ = 0.55 + Math.cos(t * 6) * 0.06;
                                const celebLeftY = 0.0;

                                targetLeftRotX = baseLeftRotX + (celebLeftX - baseLeftRotX) * heroCelebrationWeight;
                                targetLeftRotY = baseLeftRotY + (celebLeftY - baseLeftRotY) * heroCelebrationWeight;
                                targetLeftRotZ = baseLeftRotZ + (celebLeftZ - baseLeftRotZ) * heroCelebrationWeight;
                            }

                            // Aplikace klidného položení ruky na stehno při sezení
                            targetLeftRotX = targetLeftRotX * (1 - heroSitWeight) + sitArmX * heroSitWeight;
                            targetLeftRotY = targetLeftRotY * (1 - heroSitWeight) + sitLeftArmY * heroSitWeight;
                            targetLeftRotZ = targetLeftRotZ * (1 - heroSitWeight) + sitLeftArmZ * heroSitWeight;

                            player.skin.leftArm.rotation.x = targetLeftRotX;
                            player.skin.leftArm.rotation.y = targetLeftRotY;
                            player.skin.leftArm.rotation.z = targetLeftRotZ;
                        }

                        // PRAVÁ RUKA (oslava, mávání, úder pěstí, sezení)
                        if (player.skin.rightArm) {
                            let targetRotX = baseRightRotX;
                            let targetRotY = baseRightRotY;
                            let targetRotZ = baseRightRotZ;

                            // A. Oslava spuštění
                            if (heroCelebrationWeight > 0.0001) {
                                const celebRightX = -2.68 + Math.sin(t * 6 + 0.4) * 0.08;
                                const celebRightZ = -0.55 - Math.cos(t * 6) * 0.06;
                                const celebRightY = 0.0;

                                targetRotX = baseRightRotX + (celebRightX - baseRightRotX) * heroCelebrationWeight;
                                targetRotY = baseRightRotY + (celebRightY - baseRightRotY) * heroCelebrationWeight;
                                targetRotZ = baseRightRotZ + (celebRightZ - baseRightRotZ) * heroCelebrationWeight;
                            }

                            // B. Aplikace mávání rukou
                            if (waveWeight > 0.0001 && heroCelebrationWeight < 0.5) {
                                const elapsed = Math.max(0, now - heroWaveStartTime);
                                const waveSpeed = isQuickWave ? 14.0 : 9.5;
                                const waveOsc = Math.sin((elapsed / 1000) * waveSpeed);

                                const waveTargetZ = -2.35 + waveOsc * 0.32;
                                const waveTargetX = -0.32 + Math.cos((elapsed / 1000) * waveSpeed) * 0.08;
                                const waveTargetY = 0.22;

                                const waveBlend = waveWeight * (1 - heroCelebrationWeight);
                                targetRotX = targetRotX + (waveTargetX - targetRotX) * waveBlend;
                                targetRotY = targetRotY + (waveTargetY - targetRotY) * waveBlend;
                                targetRotZ = targetRotZ + (waveTargetZ - targetRotZ) * waveBlend;
                            }

                            // C. Aplikace úderu pěstí
                            if (punchWeight > 0.0001) {
                                const punchTargetX = -1.35;
                                const punchTargetY = 0.38;
                                const punchTargetZ = -0.22;

                                targetRotX = targetRotX + (punchTargetX - targetRotX) * punchWeight;
                                targetRotY = targetRotY + (punchTargetY - targetRotY) * punchWeight;
                                targetRotZ = targetRotZ + (punchTargetZ - targetRotZ) * punchWeight;
                            }

                            // Aplikace sedící pózy pro pravou ruku
                            targetRotX = targetRotX * (1 - heroSitWeight) + sitArmX * heroSitWeight;
                            targetRotY = targetRotY * (1 - heroSitWeight) + sitRightArmY * heroSitWeight;
                            targetRotZ = targetRotZ * (1 - heroSitWeight) + sitRightArmZ * heroSitWeight;

                            player.skin.rightArm.rotation.x = targetRotX;
                            player.skin.rightArm.rotation.y = targetRotY;
                            player.skin.rightArm.rotation.z = targetRotZ;
                        }

                        // NOHY (animace chůze/stání, klepání nohou v 5. minutě a sezení v 10. minutě)
                        if (player.skin.leftLeg && player.skin.rightLeg) {
                            const baseLeftLegX = -Math.sin(t * 0.8) * 0.02;
                            const baseRightLegX = Math.sin(t * 0.8) * 0.02;

                            // Rychlé nervózní klepání nohou (nepokoj v koleni / podupávání špičkou)
                            const legShakeAngle = (heroLegShakeWeight > 0.001) ? Math.sin((now / 1000) * 40) * 0.11 * heroLegShakeWeight : 0;

                            // Sedící pozice nohou (ohnuté dopředu = -1.52 rad pro přirozený mírný spád k zemi)
                            const sitLegAngle = -1.52;
                            const sitLeftLegX = sitLegAngle + Math.sin(t * 1.1) * 0.035;
                            const sitRightLegX = sitLegAngle - Math.sin(t * 1.1) * 0.035;

                            // Přirozené rozkročení nohou v sedu (ramenní šířka, eliminuje prolínání nohou do sebe)
                            const sitLegSpreadZ = 0.20; // Vytočení nohou do stran (+Z pro levou, -Z pro pravou)
                            const sitLegRollY = 0.08;   // Mírné přirozené vytočení špiček/kolen zevně

                            player.skin.leftLeg.rotation.x = baseLeftLegX * (1 - heroSitWeight) + sitLeftLegX * heroSitWeight;
                            player.skin.leftLeg.rotation.y = sitLegRollY * heroSitWeight;
                            player.skin.leftLeg.rotation.z = sitLegSpreadZ * heroSitWeight;

                            player.skin.rightLeg.rotation.x = (baseRightLegX + legShakeAngle) * (1 - heroSitWeight) + sitRightLegX * heroSitWeight;
                            player.skin.rightLeg.rotation.y = (-sitLegRollY * heroSitWeight) + (0.04 * heroLegShakeWeight * (1 - heroSitWeight));
                            player.skin.rightLeg.rotation.z = (-sitLegSpreadZ * heroSitWeight) + (0.02 * heroLegShakeWeight * (1 - heroSitWeight));
                        }

                        // Výška těla: snížení do sedu na podlahu + drobné poskakování při klepání nohou
                        if (heroSkinViewer.playerObject) {
                            const celebBounce = Math.abs(Math.sin(t * 6)) * 0.9 * heroCelebrationWeight;
                            const sitDrop = -6.4 * heroSitWeight;
                            const legShakeBounce = (heroLegShakeWeight > 0.001 && heroSitWeight < 0.1)
                                ? Math.abs(Math.sin((now / 1000) * 40)) * 0.16 * heroLegShakeWeight
                                : 0;
                            heroSkinViewer.playerObject.position.y = -1 + celebBounce + sitDrop + legShakeBounce;
                        }
                    }

                    // 7. HLAVA PLYNULE A FILMOVĚ SLEDUJE KURZOR (ŽÁDNÝ SKOK, VELMI JEMNÝ NÁKLON)
                    const headLerpRate = 1 - Math.pow(0.04, dt);
                    currentHeroHeadLookX += (targetHeroHeadLookX - currentHeroHeadLookX) * headLerpRate;
                    currentHeroHeadLookY += (targetHeroHeadLookY - currentHeroHeadLookY) * headLerpRate;

                    // Organický pružinový tlumič s nízkou tuhostí pro plynulý, nekřečovitý náklon hlavy
                    const curiositySpringK = 14.0;
                    const curiosityDamping = 12.0;
                    const curiosityDiff = targetHeroCuriosityTilt - currentHeroCuriosityTilt;
                    heroCuriosityVelocity += curiosityDiff * curiositySpringK * dt;
                    heroCuriosityVelocity *= Math.max(0, 1 - curiosityDamping * dt);
                    currentHeroCuriosityTilt += heroCuriosityVelocity * dt;

                    // Idle rozhlížení a čekání v sedě
                    let sitHeadYaw = 0;
                    let sitHeadPitch = 0;
                    if (heroSitWeight > 0.001) {
                        const waitCycle = (now * 0.001) % 18; // 18s cyklus čekání v sedě
                        if (waitCycle < 3.5) {
                            sitHeadYaw = 0;
                            sitHeadPitch = 0.04;
                        } else if (waitCycle < 7.0) {
                            const p = (waitCycle - 3.5) / 3.5;
                            sitHeadYaw = Math.sin(p * Math.PI) * 0.28;
                            sitHeadPitch = 0.02;
                        } else if (waitCycle < 10.5) {
                            sitHeadYaw = 0;
                            sitHeadPitch = 0.06;
                        } else if (waitCycle < 14.0) {
                            const p = (waitCycle - 10.5) / 3.5;
                            sitHeadYaw = -Math.sin(p * Math.PI) * 0.28;
                            sitHeadPitch = 0.02;
                        } else {
                            sitHeadYaw = 0;
                            sitHeadPitch = 0.04;
                        }
                    }

                    // Při klepání nohou se postava občas podívá dolů na nohu
                    const legShakeHeadPitch = (heroLegShakeWeight > 0.001 && heroSitWeight < 0.1)
                        ? 0.07 * heroLegShakeWeight
                        : 0;

                    if (player && player.skin && player.skin.head) {
                        let diffYaw = (currentHeroHeadLookY - totalBodyYaw) % (Math.PI * 2);
                        if (diffYaw > Math.PI) diffYaw -= Math.PI * 2;
                        if (diffYaw < -Math.PI) diffYaw += Math.PI * 2;

                        const MAX_HEAD_YAW = Math.PI / 2.3;
                        let targetHeadYaw = 0;

                        if (Math.abs(diffYaw) <= MAX_HEAD_YAW) {
                            targetHeadYaw = diffYaw;
                        } else {
                            targetHeadYaw = Math.sign(diffYaw) * (Math.PI - Math.abs(diffYaw));
                        }

                        targetHeadYaw = Math.max(-MAX_HEAD_YAW, Math.min(MAX_HEAD_YAW, targetHeadYaw));

                        const frontFactor = Math.max(0, Math.cos(diffYaw));
                        const curiosityIntensity = Math.abs(currentHeroCuriosityTilt);

                        const curiousPitch = 0.035 * curiosityIntensity;
                        const targetHeadPitch = -totalBodyPitch * frontFactor + currentHeroHeadLookX * frontFactor + Math.sin(t * 1.4) * 0.012;

                        const curiosityPulse = Math.sin(t * 2.2) * 0.008 * curiosityIntensity;

                        // Tlumení sledování myši při spánku a v sedě
                        const wakeTrackingFactor = Math.max(0, (1 - heroSleepWeight * 0.9) * (1 - heroSitWeight * 0.85));

                        player.skin.head.rotation.y = (targetHeadYaw * wakeTrackingFactor) + (sleepHeadYaw * heroSleepWeight) + (sitHeadYaw * heroSitWeight);
                        player.skin.head.rotation.x = (targetHeadPitch * wakeTrackingFactor) + (punchWeight * 0.08) + curiousPitch + (sleepHeadPitch * heroSleepWeight) + (sitHeadPitch * heroSitWeight) + legShakeHeadPitch;
                        player.skin.head.rotation.z = (-targetHeadYaw * 0.035 * wakeTrackingFactor) - (waveWeight * 0.08) + currentHeroCuriosityTilt + curiosityPulse + (sleepHeadRoll * heroSleepWeight);

                        // Anatomický protipohyb trupu
                        const bodyPart = player.skin.body || player.skin.torso;
                        if (bodyPart) {
                            bodyPart.rotation.z = -currentHeroCuriosityTilt * 0.08;
                            bodyPart.rotation.x = (sleepTorsoPitch * heroSleepWeight) + (0.04 * heroSitWeight);
                        }
                    }
                }
            }
            return new HeroIdleAnimation();
        } catch (_) {
            return new window.skinview3d.IdleAnimation();
        }
    }

    /**
     * Dynamická animace klidového stavu (Idle) pro modál výběru skinu.
     */
    function createCapeIdleAnimation() {
        if (!window.skinview3d) return null;
        try {
            class DynamicCapeIdleAnimation extends window.skinview3d.IdleAnimation {
                animate(player) {
                    super.animate(player);
                    if (player && player.cape) {
                        const t = this.progress * 3;
                        player.cape.rotation.x = 0.28 + 0.11 * Math.sin(t) + 0.04 * Math.sin(t * 2.3);
                        player.cape.rotation.z = 0.04 * Math.sin(t * 0.9);
                        player.cape.rotation.y = Math.PI + 0.02 * Math.cos(t * 1.1);
                    }
                }
            }
            return new DynamicCapeIdleAnimation();
        } catch (_) {
            return new window.skinview3d.IdleAnimation();
        }
    }

    /**
     * Dynamická animace letu (Flying) s aerodynamickým vláním pláště za postavou.
     */
    function createCapeFlyingAnimation() {
        if (!window.skinview3d) return null;
        try {
            class DynamicCapeFlyingAnimation extends window.skinview3d.FlyingAnimation {
                animate(player) {
                    super.animate(player);
                    if (player && player.cape) {
                        const t = this.progress * 8;
                        // Aerodynamické plachtění / vlání pláště za letícím hráčem
                        player.cape.rotation.x = 1.18 + 0.16 * Math.sin(t * 2) + 0.05 * Math.sin(t * 4.3);
                        player.cape.rotation.z = 0.05 * Math.sin(t * 1.5);
                        player.cape.rotation.y = Math.PI + 0.03 * Math.cos(t * 1.8);
                    }
                }
            }
            return new DynamicCapeFlyingAnimation();
        } catch (_) {
            return new window.skinview3d.FlyingAnimation();
        }
    }

    /**
     * Resolves the effective cape URL:
     * 1. Active official Mojang cape (if Microsoft auth)
     * 2. Custom cape path (if offline custom file or selected preset)
     * 3. Explicit null (NO default cape forced)
     */
    function getEffectiveCape() {
        const isMicrosoft = currentConfig.authType === 'microsoft';
        if (isMicrosoft) {
            if (activeMojangCapeUrl) return activeMojangCapeUrl;
            const capes = currentConfig.microsoftAccount?.capes || [];
            const active = capes.find(c => c.state === 'ACTIVE');
            if (active) {
                activeMojangCapeUrl = active.url;
                return active.url;
            }
            return null; // Oficiální účet bez aktivního pláště nemá žádný plášť
        } else {
            // Warez / offline: žádné pláště se nepoužívají ani nezobrazují
            return null;
        }
    }

    /**
     * Keeps emissiveMap synchronized with diffuse maps so WebKitGTK/NVIDIA PBR lighting stalls never yield solid black silhouettes.
     */
    function syncSkinViewerEmissiveMaps(viewer) {
        const playerObj = viewer && viewer.playerObject;
        if (!playerObj) return;
        const skin = playerObj.skin;
        const skinTex = (skin && skin.map) || null;
        const cape = playerObj.cape;
        const elytra = playerObj.elytra;
        const ears = playerObj.ears;
        const targets = [
            [skin && skin.layer1Material, skinTex],
            [skin && skin.layer1MaterialBiased, skinTex],
            [skin && skin.layer2Material, skinTex],
            [skin && skin.layer2MaterialBiased, skinTex],
            [cape && cape.material, (cape && cape.map) || null],
            [elytra && elytra.material, (elytra && elytra.map) || null],
            [ears && ears.material, (ears && ears.map) || null]
        ];
        for (const [mat, tex] of targets) {
            if (!mat) continue;
            const hadEmissiveMap = !!mat.emissiveMap;
            const hasTex = !!tex;
            if (mat.emissiveMap !== tex) {
                mat.emissiveMap = tex;
            }
            if (mat.emissive && typeof mat.emissive.setRGB === 'function') {
                if (hasTex) {
                    mat.emissive.setRGB(0.80, 0.80, 0.80);
                } else {
                    mat.emissive.setRGB(0, 0, 0);
                }
            }
            mat.emissiveIntensity = 1;
            if (hadEmissiveMap !== hasTex) {
                mat.needsUpdate = true;
            }
        }
    }

    /**
     * Applies normalized skin and cape textures to a SkinViewer only when they actually change.
     */
    function applySkinAndCapeToViewer(viewer, { skinUrl, capeUrl, isSlim = false, backEquipment = 'cape', force = false, onSkinLoaded, onSkinError } = {}) {
        if (!viewer || viewer._disposed) return;
        const model = isSlim ? 'slim' : 'default';
        const defaultFallbackSkin = isSlim ? 'assets/default_alex.png' : 'assets/default_steve.png';

        if (skinUrl) {
            const normSkin = toAssetSafeUrl(skinUrl);
            if (normSkin) {
                if (!force && viewer._appliedSkinUrl === normSkin) {
                    if (viewer.skinTexture && viewer.playerObject && viewer.playerObject.skin) {
                        if (viewer.playerObject.skin.modelType !== model) {
                            viewer.playerObject.skin.modelType = model;
                        }
                        viewer.playerObject.visible = true;
                        viewer.playerObject.skin.visible = true;
                        if (typeof onSkinLoaded === 'function') onSkinLoaded();
                    }
                } else {
                    viewer._appliedSkinUrl = normSkin;
                    // Bleskový fallback pro pomalé sítě: pokud ještě nemáme texturu a načítáme vzdálené URL,
                    // okamžitě vykreslíme vestavěný asset Steve/Alex, aby plátno nezůstalo černé.
                    if (normSkin.startsWith('http') && !viewer.skinTexture) {
                        try {
                            viewer.loadSkin(defaultFallbackSkin, { model });
                            if (viewer.playerObject) {
                                viewer.playerObject.visible = true;
                                if (viewer.playerObject.skin) viewer.playerObject.skin.visible = true;
                            }
                        } catch (_) { }
                    }
                    const pSkin = viewer.loadSkin(normSkin, { model });
                    if (pSkin && typeof pSkin.then === 'function') {
                        pSkin.then(() => {
                            if (viewer._disposed || viewer._appliedSkinUrl !== normSkin) return;
                            if (viewer.playerObject) {
                                viewer.playerObject.visible = true;
                                if (viewer.playerObject.skin) viewer.playerObject.skin.visible = true;
                            }
                            if (typeof onSkinLoaded === 'function') onSkinLoaded();
                            try { viewer.render(); } catch (_) { }
                        }).catch(err => {
                            console.warn('[3D VIEWER] loadSkin failed, falling back to local asset:', err);
                            if (viewer._appliedSkinUrl === normSkin) viewer._appliedSkinUrl = undefined;
                            if (normSkin !== defaultFallbackSkin) {
                                try { viewer.loadSkin(defaultFallbackSkin, { model }); } catch (_) { }
                            }
                            if (viewer.playerObject) {
                                viewer.playerObject.visible = true;
                                if (viewer.playerObject.skin) viewer.playerObject.skin.visible = true;
                            }
                            if (typeof onSkinError === 'function') onSkinError(err);
                            try { viewer.render(); } catch (_) { }
                        });
                    }
                }
            }
        } else if (skinUrl !== undefined) {
            // Explicit null/empty skin URL: immediately render bundled Steve/Alex fallback
            try {
                viewer.loadSkin(defaultFallbackSkin, { model });
                if (viewer.playerObject) {
                    viewer.playerObject.visible = true;
                    if (viewer.playerObject.skin) viewer.playerObject.skin.visible = true;
                }
            } catch (_) { }
        }

        if (capeUrl !== undefined) {
            const normCape = capeUrl ? toAssetSafeUrl(capeUrl) : '';
            if (!force && viewer._appliedCapeUrl === normCape) {
                if (normCape && viewer.playerObject) {
                    viewer.playerObject.backEquipment = backEquipment;
                }
            } else {
                viewer._appliedCapeUrl = normCape;
                if (normCape) {
                    const pCape = viewer.loadCape(normCape, { backEquipment });
                    if (pCape && typeof pCape.then === 'function') {
                        pCape.then(() => {
                            if (viewer._disposed || viewer._appliedCapeUrl !== normCape) return;
                            try { viewer.render(); } catch (_) { }
                        }).catch(err => {
                            if (viewer._appliedCapeUrl === normCape) viewer._appliedCapeUrl = undefined;
                            console.warn('[3D VIEWER] loadCape failed:', err);
                        });
                    }
                } else {
                    viewer.loadCape(null);
                }
            }
        }
        try { viewer.render(); } catch (_) { }
    }

    /**
     * Balances emissive baseline and directional light so 3D skins keep subtle depth and never turn black on WebKitGTK.
     */
    function configureSkinViewerLighting(viewer) {
        if (!viewer) return;
        if (viewer.renderer) {
            viewer.renderer.outputColorSpace = 'srgb-linear';
        }
        if (viewer.globalLight) {
            viewer.globalLight.intensity = 0.24;
        }
        if (viewer.cameraLight) {
            viewer.cameraLight.decay = 0;
            viewer.cameraLight.intensity = 0.36;
        }
        syncSkinViewerEmissiveMaps(viewer);
    }

    /**
     * Disposes a 3D SkinViewer and replaces its canvas to avoid stale WebGL2 contexts.
     */
    function disposeSkinViewerSafely(which) {
        const isHero = which === 'hero';
        const viewer = isHero ? heroSkinViewer : skinViewer;
        const canvasId = isHero ? 'heroSkinCanvas3D' : 'skinCanvas3D';
        if (isHero) {
            if (typeof cancelHeroReturn === 'function') cancelHeroReturn();
            heroSkinViewer = null;
            heroSkinNeedsSync = true;
        } else {
            if (typeof resetCapePreviewState === 'function') resetCapePreviewState(true);
            skinViewer = null;
            characterSkinNeedsSync = true;
        }
        if (viewer) {
            viewer._disposed = true;
            try { viewer.renderPaused = true; } catch (_) { }
            try {
                if (viewer.animationID !== null && viewer.animationID !== undefined) {
                    window.cancelAnimationFrame(viewer.animationID);
                    viewer.animationID = null;
                }
            } catch (_) { }
            try { viewer.animation = null; } catch (_) { }
            let gl = null;
            try {
                gl = viewer.renderer && typeof viewer.renderer.getContext === 'function'
                    ? viewer.renderer.getContext()
                    : null;
            } catch (_) { }
            try {
                if (viewer.renderer && typeof viewer.renderer.forceContextLoss === 'function') {
                    viewer.renderer.forceContextLoss();
                }
            } catch (_) { }
            try { viewer.dispose(); } catch (_) { }
            try {
                const loseExt = gl && typeof gl.getExtension === 'function'
                    ? gl.getExtension('WEBGL_lose_context')
                    : null;
                if (loseExt) loseExt.loseContext();
            } catch (_) { }
        }
        const canvasEl = document.getElementById(canvasId);
        if (canvasEl && canvasEl.parentNode) {
            try {
                canvasEl.replaceWith(canvasEl.cloneNode(false));
            } catch (_) { }
        }
        const nextCanvas = document.getElementById(canvasId);
        if (nextCanvas) {
            nextCanvas.addEventListener('webglcontextlost', (ev) => {
                ev.preventDefault();
            }, { once: true });
        }
        return nextCanvas;
    }

    /**
     * Initializes the 3D skin viewer on the main hero dashboard card.
     */
    function initHeroSkinViewer3D(force = false) {
        let canvas = document.getElementById('heroSkinCanvas3D');
        if (!canvas || !window.skinview3d) return;
        if (!isTabPaneVisible('play') || !shouldShowHeroSkin()) {
            disposeSkinViewerSafely('hero');
            return;
        }
        if (heroSkinViewer && !force) {
            document.body.classList.remove('app-in-tray-paused');
            heroSkinViewer.renderPaused = isLauncherSuspendedInTray;
            heroSkinViewer.setSize(220, 280);
            try { heroSkinViewer.render(); } catch (_) { }
            return;
        }

        try {
            disposeSkinViewerSafely('character');
            canvas = disposeSkinViewerSafely('hero');
            if (!canvas) return;

            document.body.classList.remove('app-in-tray-paused');
            ensureSkinViewerLoopGuarded();
            const isSlim = latestViewerSkinState.skinUrl
                ? !!latestViewerSkinState.isSlim
                : (currentConfig ? (currentConfig.customSkinVariant === 'slim') : false);
            heroSkinViewer = new window.skinview3d.SkinViewer({
                canvas: canvas,
                width: 220,
                height: 280,
                model: isSlim ? 'slim' : 'default',
                preserveDrawingBuffer: false,
                renderPaused: true
            });
            configureSkinViewerLighting(heroSkinViewer);
            heroSkinViewer.renderPaused = isLauncherSuspendedInTray || !isTabPaneVisible('play');

            heroWaveStartTime = Date.now() + 2000;
            lastHeroWaveTime = Date.now() + 2000;
            heroSkinViewer.camera.position.set(0, 0, 70);
            heroSkinViewer.zoom = 0.88;
            heroSkinViewer.fov = 46;
            if (heroSkinViewer.playerObject) {
                heroSkinViewer.playerObject.position.y = -1;
            }
            heroSkinViewer.autoRotate = false; // Strictly no auto-rotation
            heroSkinViewer.controls.enabled = false; // Direct smooth drag on playerWrapper
            heroSkinViewer.animation = createHeroIdleAnimation() || new window.skinview3d.IdleAnimation();

            // Set default resting pose
            heroSkinViewer.playerWrapper.rotation.set(0, 0, 0);

            // Drag to rotate with pointer events & smooth auto-return
            canvas.style.cursor = 'grab';

            canvas.onpointerdown = (e) => {
                if (!heroSkinViewer) return;
                isDraggingHero = true;
                startDragPointerX = e.clientX;
                startDragPointerY = e.clientY;
                lastDragPointerX = e.clientX;
                lastDragPointerY = e.clientY;
                heroDragVelocityY = 0;
                heroDragVelocityX = 0;

                canvas.style.cursor = 'grabbing';
                try {
                    canvas.setPointerCapture(e.pointerId);
                } catch (_) { }
            };

            canvas.onpointermove = (e) => {
                if (!isDraggingHero) return;

                const dx = e.clientX - lastDragPointerX;
                const dy = e.clientY - lastDragPointerY;
                lastDragPointerX = e.clientX;
                lastDragPointerY = e.clientY;

                // Track immediate drag velocity for momentum / dojezd
                heroDragVelocityY = dx * 0.014;
                heroDragVelocityX = dy * 0.008;

                heroManualRotY += heroDragVelocityY;
                heroManualRotX = Math.max(-0.25, Math.min(0.25, heroManualRotX + heroDragVelocityX));
            };

            const onPointerEnd = (e) => {
                if (!isDraggingHero) return;
                isDraggingHero = false;
                canvas.style.cursor = 'grab';
                try {
                    if (e.pointerId && canvas.hasPointerCapture(e.pointerId)) {
                        canvas.releasePointerCapture(e.pointerId);
                    }
                } catch (_) { }

                // Rychlý klik bez posunu vyvolá přátelské mávnutí
                const dist = Math.hypot(e.clientX - startDragPointerX, e.clientY - startDragPointerY);
                if (dist < 6) {
                    triggerHeroWave();
                }
            };

            canvas.onpointerup = onPointerEnd;
            canvas.onpointercancel = onPointerEnd;

            // Load current skin & cape immediately
            if (currentConfig || latestViewerSkinState.skinUrl) {
                let skinSrc = latestViewerSkinState.skinUrl;
                if (!skinSrc && currentConfig) {
                    const isMicrosoft = currentConfig.authType === 'microsoft';
                    const effectiveSkin = currentConfig.customSkinPath || (isMicrosoft && currentConfig.microsoftAccount ? currentConfig.microsoftAccount.skinUrl : null);
                    const msName = currentConfig.microsoftAccount?.name || currentConfig.microsoftAccount?.username;
                    const name = String((isMicrosoft ? msName : (currentConfig.offlineUsername || currentConfig.username)) || '').trim();
                    if (effectiveSkin) {
                        skinSrc = toAssetSafeUrl(effectiveSkin);
                    } else if (!name || name.toLowerCase() === 'steve' || name.toLowerCase() === 'alex') {
                        skinSrc = isSlim ? 'assets/default_alex.png' : 'assets/default_steve.png';
                    } else {
                        skinSrc = `https://minotar.net/skin/${encodeURIComponent(name)}`;
                    }
                }
                const effectiveCape = latestViewerSkinState.capeUrl !== undefined
                    ? latestViewerSkinState.capeUrl
                    : (currentConfig ? getEffectiveCape() : null);

                heroSkinNeedsSync = false;
                applySkinAndCapeToViewer(heroSkinViewer, {
                    skinUrl: skinSrc,
                    capeUrl: effectiveCape,
                    isSlim,
                    backEquipment: 'cape',
                    onSkinLoaded: () => {
                        if (heroSkinImg) heroSkinImg.classList.add('is-hidden');
                    },
                    onSkinError: (err) => {
                        console.warn('[HERO 3D] loadSkin init failed:', err);
                        if (heroSkinImg) heroSkinImg.classList.remove('is-hidden');
                    }
                });
            } else {
                try { heroSkinViewer.render(); } catch (_) { }
            }
        } catch (e) {
            console.warn('[HERO 3D] Inicializace hero 3D prohlížeče selhala:', e);
            if (heroSkinImg) {
                heroSkinImg.classList.remove('is-hidden');
                heroSkinImg.style.display = 'block';
            }
        }

        // Aktivace interaktivního sledování tlačítek (lean & glance)
        setupHeroInteractiveHoverTracking();
    }

    /**
     * Updates the 3D model, skin, and cape in the hero dashboard viewer.
     */
    function updateHeroSkinViewer3D(skinUrl, capeUrl, isSlim = false) {
        if (skinUrl) latestViewerSkinState.skinUrl = skinUrl;
        if (capeUrl !== undefined) latestViewerSkinState.capeUrl = capeUrl;
        latestViewerSkinState.isSlim = !!isSlim;

        if (!shouldShowHeroSkin()) {
            disposeSkinViewerSafely('hero');
            return;
        }

        if (!isTabPaneVisible('play')) {
            heroSkinNeedsSync = true;
            if (heroSkinViewer) heroSkinViewer.renderPaused = true;
            return;
        }

        if (!heroSkinViewer) {
            initHeroSkinViewer3D();
        }
        if (!heroSkinViewer) return;

        try {
            heroSkinNeedsSync = false;
            document.body.classList.remove('app-in-tray-paused');
            heroSkinViewer.renderPaused = isLauncherSuspendedInTray;
            heroSkinViewer.setSize(220, 280);
            const capeToLoad = capeUrl !== undefined ? capeUrl : getEffectiveCape();
            applySkinAndCapeToViewer(heroSkinViewer, {
                skinUrl,
                capeUrl: capeToLoad,
                isSlim,
                backEquipment: 'cape',
                onSkinLoaded: () => {
                    if (heroSkinImg) heroSkinImg.classList.add('is-hidden');
                },
                onSkinError: (err) => {
                    console.warn('[HERO 3D] loadSkin failed:', err);
                    if (heroSkinImg) heroSkinImg.classList.remove('is-hidden');
                }
            });
        } catch (e) {
            console.warn('[HERO 3D] Chyba při aktualizaci 3D modelu na dashboardu:', e);
        }
    }

    function initSkinViewer3D() {
        let canvas3D = document.getElementById('skinCanvas3D');
        if (!canvas3D || !window.skinview3d) return;
        if (!isTabPaneVisible('character')) {
            disposeSkinViewerSafely('character');
            return;
        }

        try {
            disposeSkinViewerSafely('hero');
            canvas3D = disposeSkinViewerSafely('character');
            if (!canvas3D) return;
            ensureSkinViewerLoopGuarded();

            skinViewer = new window.skinview3d.SkinViewer({
                canvas: canvas3D,
                width: 200,
                height: 235,
                model: currentConfig.customSkinVariant === 'slim' ? 'slim' : 'default',
                renderPaused: true
            });
            configureSkinViewerLighting(skinViewer);
            skinViewer.renderPaused = isLauncherSuspendedInTray || !isTabPaneVisible('character');

            skinViewer.camera.position.set(0, 0, 70);
            skinViewer.zoom = 0.88;
            skinViewer.fov = 46;
            if (skinViewer.playerObject) {
                skinViewer.playerObject.position.y = -1;
                skinViewer.playerObject.backEquipment = isBackEquipmentElytra ? 'elytra' : 'cape';
            }
            skinViewer.controls.enableRotate = true;
            skinViewer.controls.enableZoom = true;
            skinViewer.controls.enablePan = false;
            skinViewer.autoRotate = isAutoRotateActive;
            skinViewer.autoRotateSpeed = 1.8;
            if (skinViewer.controls && typeof skinViewer.controls.addEventListener === 'function') {
                skinViewer.controls.addEventListener('start', () => {
                    if (capePreviewTurnRaf) {
                        window.cancelAnimationFrame(capePreviewTurnRaf);
                        capePreviewTurnRaf = null;
                    }
                });
            }
            skinViewer.animation = isFlyingAnimationActive
                ? (createCapeFlyingAnimation() || new window.skinview3d.FlyingAnimation())
                : (createCapeIdleAnimation() || new window.skinview3d.IdleAnimation());

            // 3D Toolbar Buttons: [ 360° ] [ Plášť ] [ Létání ]
            const btnRotate = document.getElementById('btn3DRotateToggle');
            const btnElytra = document.getElementById('btn3DElytraToggle');
            const btnFlying = document.getElementById('btn3DFlyingToggle');
            const labelElytra = document.getElementById('label3DElytra');
            const labelFlying = document.getElementById('label3DFlying');

            if (btnRotate) {
                btnRotate.classList.toggle('active', isAutoRotateActive);
                btnRotate.onclick = () => {
                    if (!skinViewer) return;
                    isAutoRotateActive = !isAutoRotateActive;
                    skinViewer.autoRotate = isAutoRotateActive;
                    skinViewer.autoRotateSpeed = 1.8;
                    btnRotate.classList.toggle('active', isAutoRotateActive);
                };
            }

            if (btnElytra) {
                if (labelElytra) labelElytra.textContent = isBackEquipmentElytra ? 'Elytra' : 'Plášť';
                btnElytra.classList.toggle('active', !isBackEquipmentElytra);
                btnElytra.onclick = () => {
                    if (!skinViewer) return;
                    isBackEquipmentElytra = !isBackEquipmentElytra;
                    skinViewer.playerObject.backEquipment = isBackEquipmentElytra ? 'elytra' : 'cape';
                    if (labelElytra) labelElytra.textContent = isBackEquipmentElytra ? 'Elytra' : 'Plášť';
                    btnElytra.classList.toggle('active', !isBackEquipmentElytra);
                };
            }

            if (btnFlying) {
                if (labelFlying) labelFlying.textContent = isFlyingAnimationActive ? 'Postavit' : 'Létání';
                btnFlying.classList.toggle('active', isFlyingAnimationActive);
                btnFlying.onclick = () => {
                    if (!skinViewer) return;
                    isFlyingAnimationActive = !isFlyingAnimationActive;
                    if (isFlyingAnimationActive) {
                        skinViewer.animation = createCapeFlyingAnimation() || new window.skinview3d.FlyingAnimation();
                        if (labelFlying) labelFlying.textContent = 'Postavit';
                        btnFlying.classList.add('active');
                    } else {
                        skinViewer.animation = createCapeIdleAnimation() || new window.skinview3d.IdleAnimation();
                        if (labelFlying) labelFlying.textContent = 'Létání';
                        btnFlying.classList.remove('active');
                    }
                };
            }
        } catch (e) {
            console.warn('[3D VIEWER] Inicializace 3D prohlížeče selhala:', e);
        }
    }

    function updateSkinViewer3D(skinUrl, capeUrl, isSlim = false) {
        if (skinUrl) {
            lastLoadedSkinUrl = skinUrl;
            latestViewerSkinState.skinUrl = skinUrl;
        }
        if (capeUrl !== undefined) {
            lastLoadedCapeUrl = capeUrl || null;
            latestViewerSkinState.capeUrl = capeUrl;
        }
        latestViewerSkinState.isSlim = !!isSlim;

        if (!isTabPaneVisible('character')) {
            characterSkinNeedsSync = true;
            if (skinViewer) skinViewer.renderPaused = true;
            return;
        }

        if (!skinViewer) {
            initSkinViewer3D();
        }
        if (!skinViewer) return;

        try {
            characterSkinNeedsSync = false;
            skinViewer.renderPaused = isLauncherSuspendedInTray;
            applySkinAndCapeToViewer(skinViewer, {
                skinUrl,
                capeUrl,
                isSlim,
                backEquipment: isBackEquipmentElytra ? 'elytra' : 'cape',
                onSkinError: (err) => console.warn('[3D VIEWER] loadSkin failed:', err)
            });
        } catch (e) {
            console.warn('[3D VIEWER] Chyba aktualizace skinu/pláště v 3D:', e);
        }
    }

    function updateCharacterTabSkinPreview() {
        if (isTabPaneVisible('character')) {
            if (!skinViewer) {
                initSkinViewer3D();
            } else {
                skinViewer.renderPaused = isLauncherSuspendedInTray;
                skinViewer.setSize(200, 235);
            }
        }
        const isMicrosoft = currentConfig.authType === 'microsoft';
        const effectiveSkin = currentConfig.customSkinPath || (isMicrosoft && currentConfig.microsoftAccount ? currentConfig.microsoftAccount.skinUrl : null);
        const effectiveCape = getEffectiveCape();
        const isSlim = currentConfig.customSkinVariant === 'slim';
        const msName = currentConfig.microsoftAccount?.name || currentConfig.microsoftAccount?.username;
        const name = isUserAuthenticated()
            ? String((isMicrosoft ? msName : (currentConfig.offlineUsername || currentConfig.username)) || '').trim()
            : '';

        let skinSrc;
        if (effectiveSkin) {
            skinSrc = toAssetSafeUrl(effectiveSkin);
        } else if (!name || name.toLowerCase() === 'steve' || name.toLowerCase() === 'alex') {
            skinSrc = isSlim ? 'assets/default_alex.png' : 'assets/default_steve.png';
        } else {
            skinSrc = `https://minotar.net/skin/${encodeURIComponent(name)}`;
        }

        updateSkinViewer3D(skinSrc, effectiveCape, isSlim);
        if (isUserAuthenticated()) {
            updateHeroSkinViewer3D(skinSrc, effectiveCape, isSlim);
        }
        drawSkinToCanvas(skinSrc, isSlim);
        if (isMicrosoft) {
            loadMojangCapes();
        } else {
            const offCapeSec = document.getElementById('offlineCapesSection');
            if (offCapeSec) offCapeSec.style.display = 'none';
            const equippedBadge = document.getElementById('equippedCapeBadge');
            if (equippedBadge) equippedBadge.style.display = 'none';
            activeMojangCapeUrl = null;
        }
    }

    // ── Skin Canvas 2D Renderer ─────────────────────────────────────────────
    function drawSkinToCanvas(imgSrc, isSlim = false) {
        const canvas = document.getElementById('skinCanvas2D');
        const previewImg = document.getElementById('skinPreviewImg');
        if (!canvas) return;

        const resolvedImgSrc = toAssetSafeUrl(imgSrc);
        if (!resolvedImgSrc) return;
        const drawKey = `${resolvedImgSrc}|${!!isSlim}`;
        if (drawKey === lastDrawnSkin2DKey && canvas.width > 0) {
            return;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.imageSmoothingEnabled = false;

        const img = new Image();
        if (/^https?:/i.test(resolvedImgSrc)) img.crossOrigin = 'anonymous';
        img.onload = () => {
            if (!img.naturalWidth || !img.naturalHeight) return;
            lastDrawnSkin2DKey = drawKey;
            canvas.width = 128;
            canvas.height = 256;
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            const armSrcW = isSlim ? 3 : 4;
            const rArmW = armSrcW * 8;
            const lArmW = armSrcW * 8;

            // 1. Head (8x8) -> at (32, 16)
            ctx.drawImage(img, 8, 8, 8, 8, 32, 16, 64, 64);
            // Head Hat / Helm Layer (sx=40, sy=8, sw=8, sh=8)
            ctx.drawImage(img, 40, 8, 8, 8, 32, 16, 64, 64);

            // 2. Torso (8x12) -> at (32, 80)
            ctx.drawImage(img, 20, 20, 8, 12, 32, 80, 64, 96);
            if (img.height >= 64) {
                // Torso Jacket (sx=20, sy=36, sw=8, sh=12)
                ctx.drawImage(img, 20, 36, 8, 12, 32, 80, 64, 96);
            }

            // 3. Right Arm (armSrcW x 12) -> at (32 - rArmW, 80)
            ctx.drawImage(img, 44, 20, armSrcW, 12, 32 - rArmW, 80, rArmW, 96);
            if (img.height >= 64) {
                ctx.drawImage(img, 44, 36, armSrcW, 12, 32 - rArmW, 80, rArmW, 96);
            }

            // 4. Left Arm -> at (96, 80)
            if (img.height >= 64) {
                ctx.drawImage(img, 36, 52, armSrcW, 12, 96, 80, lArmW, 96);
                ctx.drawImage(img, 52, 52, armSrcW, 12, 96, 80, lArmW, 96);
            } else {
                ctx.save();
                ctx.translate(96 + lArmW, 0);
                ctx.scale(-1, 1);
                ctx.drawImage(img, 44, 20, armSrcW, 12, 0, 80, lArmW, 96);
                ctx.restore();
            }

            // 5. Right Leg (4x12) -> at (32, 176)
            ctx.drawImage(img, 4, 20, 4, 12, 32, 176, 32, 96);
            if (img.height >= 64) {
                ctx.drawImage(img, 4, 36, 4, 12, 32, 176, 32, 96);
            }

            // 6. Left Leg (4x12) -> at (64, 176)
            if (img.height >= 64) {
                ctx.drawImage(img, 20, 52, 4, 12, 64, 176, 32, 96);
                ctx.drawImage(img, 4, 52, 4, 12, 64, 176, 32, 96);
            } else {
                ctx.save();
                ctx.translate(64 + 32, 0);
                ctx.scale(-1, 1);
                ctx.drawImage(img, 4, 20, 4, 12, 0, 176, 32, 96);
                ctx.restore();
            }

            // Strictly keep 2D canvas hidden from Character stage
            canvas.style.display = 'none';
            if (previewImg) previewImg.style.display = 'none';

            // Propagate rendered canvas to hero skin
            if (heroSkinImg) {
                try {
                    heroSkinImg.src = canvas.toDataURL();
                } catch (_) { }
            }
        };
        img.onerror = () => {
            canvas.style.display = 'none';
            if (previewImg) {
                previewImg.style.display = 'block';
                previewImg.src = resolvedImgSrc;
            }
        };
        img.src = resolvedImgSrc;
    }

    // ── Cape Thumbnail Renderer (Upright 10:16 Minecraft Model, Razor Sharp) ─────
    function drawCapeModelThumb(imgSrc, canvas) {
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const resolvedImgSrc = toAssetSafeUrl(imgSrc);
        const img = new Image();
        if (/^https?:/i.test(resolvedImgSrc)) img.crossOrigin = 'anonymous';
        img.onload = () => {
            // Použijeme přesný 8x celočíselný násobek Minecraft 10x16 poměru (80x128)
            canvas.width = 80;
            canvas.height = 128;

            // Kritické: V HTML5 canvasu změna width/height resetuje imageSmoothingEnabled zpět na true!
            ctx.imageSmoothingEnabled = false;
            if ('mozImageSmoothingEnabled' in ctx) ctx.mozImageSmoothingEnabled = false;
            if ('webkitImageSmoothingEnabled' in ctx) ctx.webkitImageSmoothingEnabled = false;

            ctx.clearRect(0, 0, canvas.width, canvas.height);

            // V Minecraft 64x32 texturách je vnější lícová strana pláště (back face) na souřadnicích (1, 1, 10, 16)
            // (souřadnice 12, 1 je vnitřní rubová strana přivrácená k tělu hráče)
            const scale = (img.naturalWidth || 64) / 64;
            const sx = 1 * scale;
            const sy = 1 * scale;
            const sw = 10 * scale;
            const sh = 16 * scale;

            ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
        };
        img.onerror = () => {
            canvas.width = 80;
            canvas.height = 128;
            ctx.imageSmoothingEnabled = false;
            ctx.fillStyle = '#0a67e5';
            ctx.fillRect(0, 0, 80, 128);
        };
        img.src = resolvedImgSrc;
    }

    // ── Mojang Capes Fetcher & Renderer ─────────────────────────────────────
    async function loadMojangCapes(forceRefresh = false) {
        const container = document.getElementById('mojangCapesList');
        const equippedBadge = document.getElementById('equippedCapeBadge');
        const equippedName = document.getElementById('equippedCapeName');
        const countPill = document.getElementById('mojangCapesCount');
        const btnHideCape = document.getElementById('btnHideMojangCape');
        if (!container) return;

        if (currentConfig.authType !== 'microsoft') {
            container.innerHTML = '';
            lastRenderedCapesSignature = '';
            if (equippedBadge) equippedBadge.style.display = 'none';
            if (countPill) countPill.style.display = 'none';
            if (btnHideCape) btnHideCape.style.display = 'none';
            return;
        }

        const accountKey = currentConfig.microsoftAccount?.id
            || currentConfig.microsoftAccount?.uuid
            || currentConfig.microsoftAccount?.name
            || currentConfig.username
            || 'ms';

        try {
            let res;
            const cacheValid = !forceRefresh
                && lastMojangProfileCache.res
                && lastMojangProfileCache.accountKey === accountKey
                && (Date.now() - lastMojangProfileCache.fetchedAt < MOJANG_PROFILE_CACHE_TTL_MS);

            if (cacheValid) {
                res = lastMojangProfileCache.res;
            } else if (!forceRefresh && mojangProfileFetchPromise && mojangProfileFetchAccountKey === accountKey) {
                res = await mojangProfileFetchPromise;
            } else {
                const fetchPromise = window.api.getMojangProfile();
                mojangProfileFetchPromise = fetchPromise;
                mojangProfileFetchAccountKey = accountKey;
                try {
                    res = await fetchPromise;
                    if (res && res.success && res.profile) {
                        lastMojangProfileCache = { accountKey, fetchedAt: Date.now(), res };
                    }
                } finally {
                    if (mojangProfileFetchPromise === fetchPromise) {
                        mojangProfileFetchPromise = null;
                        mojangProfileFetchAccountKey = null;
                    }
                }
            }

            const currentAccountKey = currentConfig.microsoftAccount?.id
                || currentConfig.microsoftAccount?.uuid
                || currentConfig.microsoftAccount?.name
                || currentConfig.username
                || 'ms';
            if (currentConfig.authType !== 'microsoft' || currentAccountKey !== accountKey) {
                return;
            }

            if (res && res.success && res.profile) {
                // Automatically reflect active Mojang skin and arm model (Classic vs Slim)
                const activeSkin = (res.profile.skins || []).find(s => s.state === 'ACTIVE') || (res.profile.skins || [])[0];
                const isSlimArm = activeSkin ? (activeSkin.variant || '').toLowerCase() === 'slim' : (currentConfig.customSkinVariant === 'slim');
                if (activeSkin && activeSkin.url && !currentConfig.customSkinPath) {
                    currentConfig.customSkinVariant = isSlimArm ? 'slim' : 'classic';
                    syncMainVariantPicker(currentConfig.customSkinVariant);
                    if (currentConfig.microsoftAccount) {
                        currentConfig.microsoftAccount.skinUrl = activeSkin.url;
                    }
                    lastLoadedSkinUrl = activeSkin.url;
                }

                const capes = res.profile.capes || [];
                const activeCapeFound = capes.find(c => c.state === 'ACTIVE') || null;
                const nextCapeUrl = activeCapeFound ? activeCapeFound.url : null;
                activeMojangCapeUrl = nextCapeUrl;

                const targetSkin = (!currentConfig.customSkinPath && activeSkin && activeSkin.url)
                    ? activeSkin.url
                    : (lastLoadedSkinUrl || currentConfig.customSkinPath || currentConfig.microsoftAccount?.skinUrl || (isSlimArm ? 'assets/default_alex.png' : 'assets/default_steve.png'));

                if (capes.length === 0) {
                    lastRenderedCapesSignature = '';
                    container.innerHTML = '<div class="cape-loading-hint">Na tomto Mojang účtu nemáš žádné oficiální pláště.</div>';
                    if (equippedBadge) equippedBadge.style.display = 'none';
                    if (countPill) countPill.style.display = 'none';
                    if (btnHideCape) btnHideCape.style.display = 'none';
                    drawSkinToCanvas(targetSkin, isSlimArm);
                    updateSkinViewer3D(targetSkin, null, isSlimArm);
                    updateHeroSkinViewer3D(targetSkin, null, isSlimArm);
                    return;
                }

                if (countPill) {
                    countPill.textContent = `${capes.length} ${capes.length === 1 ? 'plášť' : capes.length < 5 ? 'pláště' : 'plášťů'}`;
                    countPill.style.display = 'inline-block';
                }

                const capesSig = `${accountKey}|${capes.map(c => `${c.id}:${c.state}`).join(',')}`;
                const hasRenderedCards = !!container.querySelector('.cape-item-card');
                if (!hasRenderedCards || lastRenderedCapesSignature !== capesSig) {
                    lastRenderedCapesSignature = capesSig;
                    container.innerHTML = capes.map((c, idx) => {
                        const isActive = c.state === 'ACTIVE';
                        return `
                            <div class="cape-item-card ${isActive ? 'active-cape' : ''}" data-cape-id="${escapeHtml(c.id)}" title="${escapeHtml(c.alias || 'Plášť')}">
                                <div class="cape-item-preview-box">
                                    <canvas class="cape-canvas-render" id="mojangCapeCanvas_${idx}" width="40" height="64"></canvas>
                                </div>
                                ${isActive ? '<span class="cape-active-indicator"><svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> Aktivní</span>' : ''}
                                <span class="cape-item-name">${escapeHtml(c.alias || 'Plášť')}</span>
                            </div>
                        `;
                    }).join('');

                    capes.forEach((c, idx) => {
                        const canvas = document.getElementById(`mojangCapeCanvas_${idx}`);
                        if (canvas) drawCapeModelThumb(c.url, canvas);
                    });

                    const capesById = new Map(capes.map(c => [String(c.id), c]));

                    // Bind click to equip cape + hover (>100ms) for 3D back-facing preview
                    container.querySelectorAll('.cape-item-card').forEach(card => {
                        const capeId = card.dataset.capeId;
                        const capeObj = capesById.get(String(capeId));

                        card.addEventListener('pointerenter', () => {
                            if (!capeObj) return;
                            if (capePreviewLeaveTimer) {
                                clearTimeout(capePreviewLeaveTimer);
                                capePreviewLeaveTimer = null;
                            }
                            if (capePreviewHoverTimer) {
                                clearTimeout(capePreviewHoverTimer);
                            }
                            capePreviewHoverTimer = setTimeout(() => {
                                capePreviewHoverTimer = null;
                                startCapePreview(capeObj);
                            }, CAPE_PREVIEW_DWELL_MS);
                        });

                        card.addEventListener('pointerleave', () => {
                            if (capePreviewHoverTimer) {
                                clearTimeout(capePreviewHoverTimer);
                                capePreviewHoverTimer = null;
                            }
                            if (!capePreviewActive) return;
                            if (capePreviewLeaveTimer) {
                                clearTimeout(capePreviewLeaveTimer);
                            }
                            capePreviewLeaveTimer = setTimeout(() => {
                                capePreviewLeaveTimer = null;
                                resetCapePreviewState(false);
                            }, CAPE_PREVIEW_LEAVE_GRACE_MS);
                        });

                        card.addEventListener('click', async () => {
                            if (capePreviewHoverTimer) {
                                clearTimeout(capePreviewHoverTimer);
                                capePreviewHoverTimer = null;
                            }
                            if (card.classList.contains('is-equipping')) return;
                            card.classList.add('is-equipping');
                            try {
                                const equipRes = await window.api.setMojangCape(capeId);
                                if (equipRes && equipRes.success) {
                                    if (capeObj && capePreviewActive) {
                                        capePreviewSavedBadgeVisible = true;
                                        capePreviewSavedBadgeText = capeObj.alias || 'Aktivní plášť';
                                        if (capeObj.url) activeMojangCapeUrl = capeObj.url;
                                    }
                                    await loadMojangCapes(true);
                                } else {
                                    showToast('Chyba při nastavování pláště: ' + (equipRes?.error || 'Neznámá chyba'), 'error');
                                }
                            } finally {
                                card.classList.remove('is-equipping');
                            }
                        });
                    });
                }

                if (equippedBadge && equippedName) {
                    if (activeCapeFound) {
                        equippedBadge.style.display = 'block';
                        equippedName.textContent = activeCapeFound.alias || 'Aktivní plášť';
                        if (btnHideCape) btnHideCape.style.display = 'inline-flex';
                    } else {
                        equippedBadge.style.display = 'none';
                        if (btnHideCape) btnHideCape.style.display = 'none';
                    }
                } else if (btnHideCape) {
                    btnHideCape.style.display = activeCapeFound ? 'inline-flex' : 'none';
                }

                // Update 2D fallback & 3D viewers at most once per profile sync (no redundant GPU texture thrashing)
                drawSkinToCanvas(targetSkin, isSlimArm);
                updateSkinViewer3D(targetSkin, nextCapeUrl, isSlimArm);
                updateHeroSkinViewer3D(targetSkin, nextCapeUrl, isSlimArm);
            } else if (res && res.expired) {
                if (countPill) countPill.style.display = 'none';
                if (btnHideCape) btnHideCape.style.display = 'none';
                container.innerHTML = `
                    <div style="text-align: center; padding: 10px 4px;">
                        <div class="cape-loading-hint" style="color: #f51515; margin-bottom: 8px;">
                            ${escapeHtml(res.error || 'Platnost Microsoft přihlášení vypršela.')}
                        </div>
                        <button type="button" class="mc-btn mc-btn-green" id="btnReloginExpiredMs" style="margin: 0 auto; justify-content: center; font-size: 11.5px; padding: 6px 14px;">
                            <span>Obnovit Microsoft přihlášení</span>
                        </button>
                    </div>
                `;
                const btnRelogin = document.getElementById('btnReloginExpiredMs');
                if (btnRelogin) {
                    btnRelogin.onclick = () => loginWithMicrosoft();
                }
                if (equippedBadge) equippedBadge.style.display = 'none';
            } else {
                if (countPill) countPill.style.display = 'none';
                if (btnHideCape) btnHideCape.style.display = 'none';
                const errText = res?.error || (currentConfig.authType === 'microsoft' ? 'Offline režim / pomalé spojení' : 'Nepřihlášen');
                container.innerHTML = `<div class="cape-loading-hint">Pláště nelze načíst (${escapeHtml(errText)}).</div>`;
            }
        } catch (e) {
            if (countPill) countPill.style.display = 'none';
            if (btnHideCape) btnHideCape.style.display = 'none';
            container.innerHTML = `<div class="cape-loading-hint">Chyba při načítání plášťů.</div>`;
        }
    }

    // ── Offline Preset & Custom Capes (Skryto pro Warez) ────────────────────
    function loadOfflinePresetCapes() {
        const container = document.getElementById('offlineCapesList');
        const offCapeSec = document.getElementById('offlineCapesSection');
        if (offCapeSec) offCapeSec.style.display = 'none';
        if (container) container.innerHTML = '';
    }

    // ── Character & Skin Handlers ───────────────────────────────────────────
    let nickDebounce = null;
    if (inputNick) {
        inputNick.addEventListener('input', (e) => {
            clearTimeout(nickDebounce);
            const val = e.target.value.trim();
            if (currentConfig.authType !== 'microsoft' && val) {
                currentConfig.offlineUsername = val;
                if (currentConfig.authType === 'offline') {
                    currentConfig.username = val;
                }
            }
            nickDebounce = setTimeout(() => {
                if (skinCaption) skinCaption.textContent = val ? `3D Náhled: ${val}` : '3D Náhled';
                if (!currentConfig.customSkinPath && currentConfig.authType !== 'microsoft') {
                    const isSlim = currentConfig.customSkinVariant === 'slim';
                    const skinToDraw = (!val || val.toLowerCase() === 'steve' || val.toLowerCase() === 'alex')
                        ? (isSlim ? 'assets/default_alex.png' : 'assets/default_steve.png')
                        : `https://minotar.net/skin/${encodeURIComponent(val)}`;
                    drawSkinToCanvas(skinToDraw, isSlim);
                    updateSkinViewer3D(skinToDraw, getEffectiveCape(), isSlim);
                    if (isUserAuthenticated()) {
                        updateHeroSkinViewer3D(skinToDraw, getEffectiveCape(), isSlim);
                    }
                }
            }, 300);
        });
    }

    function unwrapPickedFileResult(picked) {
        if (!picked) return { canceled: true, filePath: null, dataUrl: null, error: null };
        if (typeof picked === 'string') {
            return { canceled: false, filePath: picked, dataUrl: null, error: null };
        }
        if (typeof picked === 'object') {
            if (picked.canceled || !picked.filePath) {
                return { canceled: true, filePath: null, dataUrl: null, error: picked.error || null };
            }
            return {
                canceled: false,
                filePath: String(picked.filePath),
                dataUrl: typeof picked.dataUrl === 'string' ? picked.dataUrl : null,
                error: picked.error || null
            };
        }
        return { canceled: true, filePath: null, dataUrl: null, error: null };
    }

    function readFileAsBase64Png(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
            reader.onerror = () => reject(reader.error || new Error('Nepodařilo se přečíst soubor.'));
            reader.readAsDataURL(file);
        });
    }

    // ── Sliding-Pill Variant State & New-Skin Staging ───────────────────────
    function setVariantPickerState(containerEl, variant) {
        if (!containerEl) return;
        const isSlim = String(variant || '').toLowerCase() === 'slim';
        const norm = isSlim ? 'slim' : 'classic';
        containerEl.dataset.selected = norm;
        containerEl.querySelectorAll('.btn-variant-toggle').forEach(btn => {
            const active = (btn.dataset.variant === 'slim') === isSlim;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', String(active));
        });
    }

    const skinMainVariantBtns = document.getElementById('skinMainVariantBtns');
    const skinPendingBar = document.getElementById('skinPendingBar');
    const skinPendingFilename = document.getElementById('skinPendingFilename');
    const skinPendingVariantBtns = document.getElementById('skinPendingVariantBtns');
    const skinPendingStatus = document.getElementById('skinPendingStatus');
    const btnPendingVariantClassic = document.getElementById('btnPendingVariantClassic');
    const btnPendingVariantSlim = document.getElementById('btnPendingVariantSlim');
    const btnCancelPendingSkin = document.getElementById('btnCancelPendingSkin');
    const btnConfirmPendingSkin = document.getElementById('btnConfirmPendingSkin');

    function syncMainVariantPicker(variant) {
        setVariantPickerState(skinMainVariantBtns, variant);
    }

    function setPendingSkinStatus(message, tone) {
        if (!skinPendingStatus) return;
        skinPendingStatus.textContent = message || '';
        skinPendingStatus.classList.toggle('is-error', tone === 'error');
        skinPendingStatus.classList.toggle('is-success', tone === 'success');
    }

    function detectSkinVariantFromDataUrl(dataUrl) {
        const fallback = currentConfig.customSkinVariant === 'slim' ? 'slim' : 'classic';
        if (!dataUrl || typeof dataUrl !== 'string') return Promise.resolve(fallback);
        return new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
                try {
                    if (img.naturalWidth !== 64 || img.naturalHeight !== 64) {
                        resolve(fallback);
                        return;
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = 64;
                    canvas.height = 64;
                    const ctx = canvas.getContext('2d', { willReadFrequently: true });
                    if (!ctx) {
                        resolve(fallback);
                        return;
                    }
                    ctx.drawImage(img, 0, 0);
                    const p1 = ctx.getImageData(54, 20, 1, 1).data[3];
                    const p2 = ctx.getImageData(55, 20, 1, 1).data[3];
                    resolve((p1 === 0 && p2 === 0) ? 'slim' : 'classic');
                } catch (_) {
                    resolve(fallback);
                }
            };
            img.onerror = () => resolve(fallback);
            img.src = dataUrl;
        });
    }

    function extractFileNameFromPath(filePath) {
        if (!filePath || typeof filePath !== 'string') return 'skin.png';
        return filePath.split(/[\\/]/).pop() || 'skin.png';
    }

    let pendingSkin = null;
    let pendingSkinBusy = false;

    function applyPendingSkinPreview() {
        if (!pendingSkin || !pendingSkin.dataUrl) return;
        const isSlim = pendingSkin.variant === 'slim';
        drawSkinToCanvas(pendingSkin.dataUrl, isSlim);
        updateSkinViewer3D(pendingSkin.dataUrl, getEffectiveCape(), isSlim);
        if (skinViewer?.playerObject?.skin) {
            skinViewer.playerObject.skin.modelType = isSlim ? 'slim' : 'default';
        }
    }

    function closePendingSkinBar(restoreCurrent) {
        pendingSkin = null;
        pendingSkinBusy = false;
        setPendingSkinStatus('', null);
        if (btnConfirmPendingSkin) {
            btnConfirmPendingSkin.disabled = false;
            btnConfirmPendingSkin.textContent = 'Nastavit skin';
        }
        if (btnCancelPendingSkin) btnCancelPendingSkin.disabled = false;
        if (skinPendingBar) {
            skinPendingBar.classList.remove('is-open');
            skinPendingBar.setAttribute('aria-hidden', 'true');
        }
        if (restoreCurrent) {
            updateCharacterTabSkinPreview();
        }
    }

    async function stageNewSkin({ filePath = null, dataBase64 = null, dataUrl = null, fileName = null }) {
        const resolvedUrl = dataUrl || dataBase64 || null;
        const resolvedName = fileName || extractFileNameFromPath(filePath);
        if (!resolvedUrl && !filePath) return;

        const detectedVariant = await detectSkinVariantFromDataUrl(resolvedUrl);
        pendingSkin = {
            filePath: filePath || null,
            dataBase64: dataBase64 || null,
            dataUrl: resolvedUrl,
            fileName: resolvedName,
            variant: detectedVariant
        };

        if (skinPendingFilename) {
            skinPendingFilename.textContent = resolvedName;
            skinPendingFilename.title = resolvedName;
        }
        setVariantPickerState(skinPendingVariantBtns, detectedVariant);
        setPendingSkinStatus('', null);
        if (btnConfirmPendingSkin) {
            btnConfirmPendingSkin.disabled = false;
            btnConfirmPendingSkin.textContent = currentConfig.authType === 'microsoft'
                ? 'Nahrát na Mojang'
                : 'Nastavit skin';
        }
        if (btnCancelPendingSkin) btnCancelPendingSkin.disabled = false;
        if (skinPendingBar) {
            skinPendingBar.classList.add('is-open');
            skinPendingBar.setAttribute('aria-hidden', 'false');
        }
        applyPendingSkinPreview();
    }

    if (btnPendingVariantClassic && btnPendingVariantSlim) {
        btnPendingVariantClassic.addEventListener('click', () => {
            if (!pendingSkin || pendingSkinBusy) return;
            pendingSkin.variant = 'classic';
            setVariantPickerState(skinPendingVariantBtns, 'classic');
            applyPendingSkinPreview();
        });
        btnPendingVariantSlim.addEventListener('click', () => {
            if (!pendingSkin || pendingSkinBusy) return;
            pendingSkin.variant = 'slim';
            setVariantPickerState(skinPendingVariantBtns, 'slim');
            applyPendingSkinPreview();
        });
    }

    if (btnCancelPendingSkin) {
        btnCancelPendingSkin.addEventListener('click', () => {
            if (pendingSkinBusy) return;
            closePendingSkinBar(true);
        });
    }

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && pendingSkin && !pendingSkinBusy && isTabPaneVisible('character')) {
            closePendingSkinBar(true);
        }
    });

    if (btnConfirmPendingSkin) {
        btnConfirmPendingSkin.addEventListener('click', async () => {
            if (!pendingSkin || pendingSkinBusy) return;
            const staged = pendingSkin;
            const variant = staged.variant === 'slim' ? 'slim' : 'classic';
            const isSlim = variant === 'slim';
            pendingSkinBusy = true;
            btnConfirmPendingSkin.disabled = true;
            if (btnCancelPendingSkin) btnCancelPendingSkin.disabled = true;
            setPendingSkinStatus('', null);

            const isMs = currentConfig.authType === 'microsoft';
            btnConfirmPendingSkin.innerHTML = `<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>${isMs ? 'Nahrávám...' : 'Ukládám...'}</span>`;

            try {
                if (isMs) {
                    let targetPath = staged.filePath;
                    if (!targetPath && staged.dataBase64) {
                        const savedTemp = await window.api.saveDraggedSkin({ dataBase64: staged.dataBase64 });
                        if (!savedTemp || !savedTemp.success) {
                            throw new Error(savedTemp?.error || 'Nepodařilo se uložit soubor skinu.');
                        }
                        targetPath = savedTemp.customSkinPath || savedTemp.path || null;
                    }
                    if (!targetPath) {
                        throw new Error('Chybí cesta k souboru skinu.');
                    }
                    const res = await window.api.uploadMojangSkin(targetPath, variant);
                    if (!res || !res.success) {
                        throw new Error(res?.error || 'Mojang odmítl nahrání skinu.');
                    }
                    if (window._clearSkinTextureCache) window._clearSkinTextureCache();
                    currentConfig.customSkinPath = null;
                    currentConfig.customSkinVariant = variant;
                    syncMainVariantPicker(variant);
                    const previewUrl = res.skin?.url || res.skinDataUrl || staged.dataUrl;
                    if (currentConfig.microsoftAccount && res.skin?.url) {
                        currentConfig.microsoftAccount.skinUrl = res.skin.url;
                    }
                    if (previewUrl) {
                        lastLoadedSkinUrl = previewUrl;
                        drawSkinToCanvas(previewUrl, isSlim);
                        updateSkinViewer3D(previewUrl, getEffectiveCape(), isSlim);
                        updateHeroSkinViewer3D(previewUrl, getEffectiveCape(), isSlim);
                    }
                    appendLog(`[MOJANG] Skin (${isSlim ? 'Slim' : 'Normal'}) aktualizován: ${staged.fileName}`);
                    setPendingSkinStatus(`Skin uložen (${isSlim ? 'Slim' : 'Normal'}).`, 'success');
                    btnConfirmPendingSkin.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> <span>Nahráno</span>';
                    setTimeout(() => {
                        if (pendingSkin === staged) closePendingSkinBar(false);
                    }, 900);
                } else {
                    const res = await window.api.saveDraggedSkin(
                        staged.filePath
                            ? { filePath: staged.filePath }
                            : { dataBase64: staged.dataBase64 }
                    );
                    if (!res || !res.success) {
                        throw new Error(res?.error || 'Nepodařilo se uložit skin.');
                    }
                    const savedPath = (typeof res.customSkinPath === 'string' && res.customSkinPath)
                        ? res.customSkinPath
                        : (typeof res.path === 'string' ? res.path : staged.filePath);
                    const saveMeta = await window.api.saveOfflineSkin({
                        skinPath: savedPath,
                        variant
                    });
                    if (saveMeta && saveMeta.success === false) {
                        throw new Error(saveMeta.error || 'Nepodařilo se uložit model skinu.');
                    }
                    currentConfig.customSkinPath = savedPath;
                    currentConfig.customSkinVariant = variant;
                    syncMainVariantPicker(variant);
                    if (window._clearSkinTextureCache) window._clearSkinTextureCache();
                    updateUserUI(currentConfig.username, currentConfig.authType || 'none', res.dataUrl || staged.dataUrl || savedPath);
                    appendLog(`[SKIN] Skin (${isSlim ? 'Slim' : 'Normal'}) nastaven: ${staged.fileName}`);
                    setPendingSkinStatus(`Skin uložen (${isSlim ? 'Slim' : 'Normal'}).`, 'success');
                    btnConfirmPendingSkin.innerHTML = '<svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> <span>Uloženo</span>';
                    setTimeout(() => {
                        if (pendingSkin === staged) closePendingSkinBar(false);
                    }, 900);
                }
            } catch (err) {
                pendingSkinBusy = false;
                btnConfirmPendingSkin.disabled = false;
                if (btnCancelPendingSkin) btnCancelPendingSkin.disabled = false;
                btnConfirmPendingSkin.textContent = isMs ? 'Nahrát na Mojang' : 'Nastavit skin';
                setPendingSkinStatus(err?.message || 'Uložení selhalo.', 'error');
            }
        });
    }

    // Model variant toggles (Normal 4px vs Slim 3px)
    const btnVariantClassic = document.getElementById('btnVariantClassic');
    const btnVariantSlim = document.getElementById('btnVariantSlim');
    if (btnVariantClassic && btnVariantSlim) {
        syncMainVariantPicker(currentConfig.customSkinVariant || 'classic');
        btnVariantClassic.addEventListener('click', async () => {
            currentConfig.customSkinVariant = 'classic';
            syncMainVariantPicker('classic');
            await window.api.saveOfflineSkin({ variant: 'classic' });
            if (skinViewer?.playerObject?.skin) skinViewer.playerObject.skin.modelType = 'default';
            if (heroSkinViewer?.playerObject?.skin) heroSkinViewer.playerObject.skin.modelType = 'default';
            if (pendingSkin) {
                pendingSkin.variant = 'classic';
                setVariantPickerState(skinPendingVariantBtns, 'classic');
                applyPendingSkinPreview();
            } else {
                updateCharacterTabSkinPreview();
            }
        });
        btnVariantSlim.addEventListener('click', async () => {
            currentConfig.customSkinVariant = 'slim';
            syncMainVariantPicker('slim');
            await window.api.saveOfflineSkin({ variant: 'slim' });
            if (skinViewer?.playerObject?.skin) skinViewer.playerObject.skin.modelType = 'slim';
            if (heroSkinViewer?.playerObject?.skin) heroSkinViewer.playerObject.skin.modelType = 'slim';
            if (pendingSkin) {
                pendingSkin.variant = 'slim';
                setVariantPickerState(skinPendingVariantBtns, 'slim');
                applyPendingSkinPreview();
            } else {
                updateCharacterTabSkinPreview();
            }
        });
    }

    // Microsoft: Select Skin to stage (Normal vs Slim before uploading)
    const btnUploadMojangSkin = document.getElementById('btnUploadMojangSkin');
    if (btnUploadMojangSkin) {
        btnUploadMojangSkin.addEventListener('click', async () => {
            try {
                const picked = unwrapPickedFileResult(await window.api.selectSkinFile());
                if (picked.canceled || !picked.filePath) {
                    if (picked.error) showToast(picked.error, 'error');
                    return;
                }
                let dataUrl = picked.dataUrl;
                if (!dataUrl && typeof window.api.readSkinPreview === 'function') {
                    const preview = await window.api.readSkinPreview(picked.filePath);
                    if (preview && preview.success) dataUrl = preview.dataUrl;
                }
                await stageNewSkin({
                    filePath: picked.filePath,
                    dataUrl,
                    fileName: extractFileNameFromPath(picked.filePath)
                });
            } catch (e) {
                showToast('Chyba při výběru skinu: ' + e.message, 'error');
            }
        });
    }

    // Microsoft: Reset Skin on Mojang Account
    const btnResetMojangSkin = document.getElementById('btnResetMojangSkin');
    if (btnResetMojangSkin) {
        btnResetMojangSkin.addEventListener('click', async () => {
            const confirmed = await showConfirmModal({
                title: 'Resetovat skin?',
                message: 'Opravdu chceš resetovat svůj oficiální skin na výchozí Steve/Alex?',
                confirmText: 'Resetovat',
                danger: true
            });
            if (!confirmed) return;
            const res = await window.api.resetMojangSkin();
            if (res && res.success) {
                if (window._clearSkinTextureCache) window._clearSkinTextureCache();
                temporaryButtonText(
                    btnResetMojangSkin,
                    '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> <span>Resetováno</span>',
                    1800
                );
                const isSlim = currentConfig.customSkinVariant === 'slim';
                const defaultSkin = isSlim ? 'assets/default_alex.png' : 'assets/default_steve.png';
                if (currentConfig.microsoftAccount) {
                    currentConfig.microsoftAccount.skinUrl = null;
                }
                currentConfig.customSkinPath = null;
                drawSkinToCanvas(defaultSkin, isSlim);
                updateSkinViewer3D(defaultSkin, getEffectiveCape(), isSlim);
                updateHeroSkinViewer3D(defaultSkin, getEffectiveCape(), isSlim);
            } else {
                showToast('Reset selhal: ' + (res?.error || 'Chyba'), 'error');
            }
        });
    }

    // Microsoft: Hide / Unequip Cape
    const btnHideMojangCape = document.getElementById('btnHideMojangCape');
    if (btnHideMojangCape) {
        btnHideMojangCape.addEventListener('click', async () => {
            const res = await window.api.setMojangCape(null);
            if (res && res.success) {
                await loadMojangCapes(true);
            } else {
                showToast('Chyba: ' + (res?.error || 'Chyba'), 'error');
            }
        });
    }

    const btnRefreshMojangCapes = document.getElementById('btnRefreshMojangCapes');
    if (btnRefreshMojangCapes) {
        btnRefreshMojangCapes.addEventListener('click', () => loadMojangCapes(true));
    }

    // Offline / Warez: Select local custom skin (.png) -> stage for Normal/Slim choice
    if (btnSelectSkinFile) {
        btnSelectSkinFile.addEventListener('click', async () => {
            try {
                const picked = unwrapPickedFileResult(await window.api.selectSkinFile());
                if (picked.canceled || !picked.filePath) {
                    if (picked.error) showToast(picked.error, 'error');
                    return;
                }
                let dataUrl = picked.dataUrl;
                if (!dataUrl && typeof window.api.readSkinPreview === 'function') {
                    const preview = await window.api.readSkinPreview(picked.filePath);
                    if (preview && preview.success) dataUrl = preview.dataUrl;
                }
                await stageNewSkin({
                    filePath: picked.filePath,
                    dataUrl,
                    fileName: extractFileNameFromPath(picked.filePath)
                });
            } catch (err) {
                showToast('Chyba při výběru skinu: ' + err.message, 'error');
            }
        });
    }

    // Drag & Drop Skin Upload Support (Tauri v2 Native + HTML5 fallback)
    const skinWrapper = document.getElementById('skinCanvasWrapper');
    const setSkinDragOver = (active) => {
        if (skinWrapper) {
            skinWrapper.classList.toggle('is-drag-over', Boolean(active));
        }
    };

    async function handleDroppedSkinPaths(paths) {
        if (!Array.isArray(paths) || paths.length === 0) return;
        const firstPath = String(paths[0] || '').trim();
        if (!firstPath.toLowerCase().endsWith('.png')) {
            showToast('Soubor skinu musí být ve formátu .png', 'error');
            return;
        }
        try {
            if (typeof window.api.readSkinPreview === 'function') {
                const preview = await window.api.readSkinPreview(firstPath);
                if (preview && preview.success) {
                    await stageNewSkin({
                        filePath: preview.filePath || firstPath,
                        dataUrl: preview.dataUrl,
                        fileName: preview.fileName || extractFileNameFromPath(firstPath)
                    });
                    return;
                }
                showToast('Chyba při čtení skinu: ' + (preview?.error || 'Neznámá chyba'), 'error');
                return;
            }
            await stageNewSkin({
                filePath: firstPath,
                fileName: extractFileNameFromPath(firstPath)
            });
        } catch (err) {
            showToast('Chyba při přetahování skinu: ' + err.message, 'error');
        }
    }

    if (window.api && typeof window.api.onFileDragDrop === 'function') {
        window.api.onFileDragDrop((evt) => {
            if (!evt || !isTabPaneVisible('character')) {
                setSkinDragOver(false);
                return;
            }
            if (evt.type === 'enter' || evt.type === 'over') {
                setSkinDragOver(true);
            } else if (evt.type === 'leave') {
                setSkinDragOver(false);
            } else if (evt.type === 'drop') {
                setSkinDragOver(false);
                handleDroppedSkinPaths(evt.paths);
            }
        });
    }

    if (skinWrapper) {
        ['dragenter', 'dragover'].forEach(eventName => {
            skinWrapper.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                setSkinDragOver(true);
            });
        });

        ['dragleave', 'dragend'].forEach(eventName => {
            skinWrapper.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (e.relatedTarget && skinWrapper.contains(e.relatedTarget)) return;
                setSkinDragOver(false);
            });
        });

        skinWrapper.addEventListener('drop', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            setSkinDragOver(false);

            const files = e.dataTransfer?.files;
            if (!files || files.length === 0) return;

            const file = files[0];
            if (!file.name.toLowerCase().endsWith('.png')) {
                showToast('Soubor skinu musí být ve formátu .png', 'error');
                return;
            }

            try {
                if (typeof file.path === 'string' && file.path.trim()) {
                    await handleDroppedSkinPaths([file.path]);
                } else {
                    const dataUrl = await readFileAsBase64Png(file);
                    await stageNewSkin({
                        dataBase64: dataUrl,
                        dataUrl,
                        fileName: file.name
                    });
                }
            } catch (err) {
                showToast('Chyba při přetahování skinu: ' + err.message, 'error');
            }
        });
    }

    // Offline / Warez: Select local custom cape (.png)
    const btnSelectCapeFile = document.getElementById('btnSelectCapeFile');
    if (btnSelectCapeFile) {
        btnSelectCapeFile.addEventListener('click', async () => {
            try {
                const picked = unwrapPickedFileResult(await window.api.selectCapeFile());
                if (picked.canceled || !picked.filePath) {
                    if (picked.error) showToast(picked.error, 'error');
                    return;
                }
                const saveRes = await window.api.saveOfflineSkin({ capePath: picked.filePath });
                if (saveRes && saveRes.success === false) {
                    showToast('Chyba při ukládání pláště: ' + (saveRes.error || 'Neznámá chyba'), 'error');
                    return;
                }
                const savedCape = (typeof saveRes?.customCapePath === 'string' && saveRes.customCapePath)
                    ? saveRes.customCapePath
                    : picked.filePath;
                currentConfig.customCapePath = savedCape;
                if (window._clearSkinTextureCache) window._clearSkinTextureCache();
                updateUserUI(currentConfig.username, currentConfig.authType || 'none', currentConfig.customSkinPath);
                loadOfflinePresetCapes();
                temporaryButtonText(
                    btnSelectCapeFile,
                    '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> <span>Uloženo</span>',
                    1800
                );
                appendLog(`[CAPE] Vlastní offline plášť nastaven: ${savedCape}`);
            } catch (err) {
                showToast('Chyba při výběru pláště: ' + err.message, 'error');
            }
        });
    }

    // Offline / Warez: Remove local custom cape
    const btnRemoveOfflineCape = document.getElementById('btnRemoveOfflineCape');
    if (btnRemoveOfflineCape) {
        btnRemoveOfflineCape.addEventListener('click', async () => {
            currentConfig.customCapePath = null;
            await window.api.saveOfflineSkin({ capePath: null });
            updateUserUI(currentConfig.username, currentConfig.authType || 'none', currentConfig.customSkinPath);
            loadOfflinePresetCapes();
            temporaryButtonText(
                btnRemoveOfflineCape,
                '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> <span>Odebráno</span>',
                1600
            );
        });
    }

    // Offline Testing: Save character nick & activate offline test session
    if (btnSaveCharacter) {
        btnSaveCharacter.addEventListener('click', async () => {
            let nick = inputNick ? inputNick.value.trim() : '';
            if (!nick) {
                nick = generateRandomOfflineNick();
                if (inputNick) inputNick.value = nick;
            }
            // Pokud hráč zadá nick svého přihlášeného Microsoft účtu, automaticky přepneme na Microsoft
            const msName = currentConfig.microsoftAccount?.name || currentConfig.microsoftAccount?.username;
            if (msName && nick.toLowerCase() === msName.toLowerCase()) {
                currentConfig.authType = 'microsoft';
                currentConfig.accountType = 'microsoft';
                currentConfig.username = msName;
                await window.api.saveConfig({ authType: 'microsoft', accountType: 'microsoft', username: msName });
                updateUserUI(msName, 'microsoft', currentConfig.microsoftAccount.skinUrl);
                temporaryButtonText(btnSaveCharacter, '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> <span>Uloženo</span>');
                showToast(`Nick "${msName}" patří tvému oficiálnímu účtu. Přepnuto na Microsoft přihlášení.`, 'success');
                return;
            }

            currentConfig.offlineUsername = nick;
            currentConfig.username = nick;
            const res = await window.api.loginOffline(nick);
            if (res && res.success) {
                const finalNick = (res.username && String(res.username).trim()) || nick;
                currentConfig.username = finalNick;
                currentConfig.offlineUsername = finalNick;
                currentConfig.authType = 'offline';
                currentConfig.accountType = 'offline';
                if (inputNick) inputNick.value = finalNick;
                updateUserUI(finalNick, 'offline', currentConfig.customSkinPath);
                temporaryButtonText(btnSaveCharacter, '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-svg--green" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg> <span>Uloženo</span>');
                showToast(`Offline testovací účet "${finalNick}" aktivován.`, 'success');
            }
        });
    }

    function applyMicrosoftProfileToRenderer(res) {
        if (!res || !res.success || !res.profile || !res.profile.name) return false;
        const prevName = currentConfig.microsoftAccount?.name || currentConfig.username || '';
        const prevSkin = currentConfig.microsoftAccount?.skinUrl || '';
        const newName = res.profile.name;
        const newSkin = res.profile.skinUrl || prevSkin;

        currentConfig.username = newName;
        currentConfig.authType = 'microsoft';
        currentConfig.microsoftAccount = {
            ...(currentConfig.microsoftAccount || {}),
            ...(res.auth || {}),
            name: newName,
            username: newName,
            skinUrl: newSkin,
            skins: res.profile.skins || currentConfig.microsoftAccount?.skins || [],
            capes: res.profile.capes || currentConfig.microsoftAccount?.capes || []
        };
        if (res.profile.skinVariant) {
            currentConfig.customSkinVariant = res.profile.skinVariant.toLowerCase() === 'slim' ? 'slim' : 'classic';
            syncMainVariantPicker(currentConfig.customSkinVariant);
        }
        if ((prevName !== newName || prevSkin !== newSkin) && window._clearSkinTextureCache) {
            window._clearSkinTextureCache();
        }
        updateUserUI(newName, 'microsoft', newSkin);
        return prevName !== newName;
    }

    function syncMicrosoftProfileInBackground() {
        if (!window.api || typeof window.api.refreshMicrosoftProfile !== 'function') return;
        window.api.refreshMicrosoftProfile()
            .then((res) => {
                if (res && res.success && res.profile) {
                    applyMicrosoftProfileToRenderer(res);
                }
            })
            .catch(() => { });
    }

    if (window.api && typeof window.api.onAuthProfileUpdated === 'function') {
        window.api.onAuthProfileUpdated((res) => {
            if (applyMicrosoftProfileToRenderer(res)) {
                appendLog(`[AUTH] Mojang profil aktualizován na: ${res.profile.name}`);
            }
        });
    }

    let activeMsAuthStatusCallback = null;

    // Microsoft Account Interactive Login
    if (window.api && window.api.onAuthStatus) {
        window.api.onAuthStatus((statusText) => {
            const loadingHtml = `<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>${escapeHtml(statusText)}</span>`;
            if (authMicrosoftBtn && authMicrosoftBtn.disabled) {
                authMicrosoftBtn.innerHTML = loadingHtml;
            }
            if (btnHeroLoginMicrosoft && btnHeroLoginMicrosoft.disabled) {
                btnHeroLoginMicrosoft.innerHTML = loadingHtml;
            }
            if (typeof activeMsAuthStatusCallback === 'function') {
                try { activeMsAuthStatusCallback(statusText); } catch (_) { }
            }
            appendLog(`[AUTH] ${statusText}`);
        });
    }

    async function loginWithMicrosoft(options = {}) {
        const opts = (options && typeof options === 'object' && !(options instanceof Event)) ? options : {};
        const customBtn = opts.buttonEl || null;
        const onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : null;
        const silentToast = Boolean(opts.silentToast);

        const msButtons = Array.from(new Set([authMicrosoftBtn, btnHeroLoginMicrosoft, customBtn].filter(Boolean)));
        if (msButtons.length === 0) return { success: false, error: 'Tlačítko přihlášení není dostupné.' };

        const savedHtml = msButtons.map(btn => [btn, btn.innerHTML]);
        const waitingHtml = '<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>Čekám na okno Microsoftu...</span>';
        msButtons.forEach(btn => {
            btn.disabled = true;
            btn.innerHTML = waitingHtml;
        });
        if (onStatus) {
            activeMsAuthStatusCallback = (statusText) => {
                if (customBtn && customBtn.disabled) {
                    customBtn.innerHTML = `<svg class="ui-icon-svg ui-icon-svg--xs ui-icon-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10" stroke-dasharray="32" stroke-dashoffset="12"/></svg> <span>${escapeHtml(statusText)}</span>`;
                }
                onStatus(statusText);
            };
        }
        appendLog('[AUTH] Otevírám oficiální Microsoft přihlašovací okno...');

        try {
            const res = await window.api.loginMicrosoft();
            if (res && res.success && res.profile) {
                currentConfig.accountType = 'microsoft';
                applyMicrosoftProfileToRenderer(res);
                appendLog(`[AUTH] Microsoft účet přihlášen: ${res.profile.name}`);
                if (!silentToast) {
                    showToast(`Microsoft účet přihlášen: ${res.profile.name}`, 'success');
                }
                return { success: true, profile: res.profile };
            }
            const errMsg = (res && res.error) ? res.error : 'Přihlášení bylo zrušeno.';
            appendLog(`[AUTH] Přihlášení k Microsoft účtu: ${errMsg}`);
            if (!silentToast) {
                showToast(errMsg, 'error');
            }
            return { success: false, error: errMsg };
        } catch (err) {
            const errMsg = err?.message || String(err);
            appendLog(`[AUTH] Chyba při přihlašování: ${errMsg}`);
            if (!silentToast) {
                showToast(`Chyba: ${errMsg}`, 'error');
            }
            return { success: false, error: errMsg };
        } finally {
            activeMsAuthStatusCallback = null;
            savedHtml.forEach(([btn, origHtml]) => {
                btn.disabled = false;
                btn.innerHTML = origHtml;
            });
        }
    }

    async function activateOfflineTestAccount(preferredNick = null, options = {}) {
        const silentToast = Boolean(options && options.silentToast);
        let nick = String(preferredNick || '').trim();
        if (!nick) {
            const typedNick = (inputNick && currentConfig.authType !== 'microsoft') ? inputNick.value.trim() : '';
            nick = typedNick || currentConfig.offlineUsername || generateRandomOfflineNick();
        }
        if (inputNick) inputNick.value = nick;

        const res = await window.api.loginOffline(nick);
        if (res && (res.success || res.name || res.username)) {
            const finalNick = String(res.username || res.name || nick).trim() || generateRandomOfflineNick();
            currentConfig.username = finalNick;
            currentConfig.offlineUsername = finalNick;
            currentConfig.authType = 'offline';
            currentConfig.accountType = 'offline';
            if (inputNick) inputNick.value = finalNick;
            await window.api.saveConfig({
                authType: 'offline',
                accountType: 'offline',
                username: finalNick,
                offlineUsername: finalNick
            });
            updateUserUI(finalNick, 'offline', currentConfig.customSkinPath);
            appendLog(`[AUTH] Aktivován offline testovací režim pro nick: ${finalNick}`);
            if (!silentToast) {
                showToast(`Aktivován offline testovací účet: ${finalNick}`, 'info');
            }
            return true;
        }
        if (res && res.error && !silentToast) {
            showToast(res.error, 'error');
        }
        return false;
    }

    if (btnHeroLoginMicrosoft) {
        btnHeroLoginMicrosoft.addEventListener('click', async () => {
            const msAcc = currentConfig.microsoftAccount;
            const msName = msAcc?.name || msAcc?.username;
            if (msAcc && msName) {
                currentConfig.authType = 'microsoft';
                currentConfig.accountType = 'microsoft';
                currentConfig.username = msName;
                await window.api.saveConfig({
                    authType: 'microsoft',
                    accountType: 'microsoft',
                    username: msName
                });
                updateUserUI(msName, 'microsoft', msAcc.skinUrl);
                syncMicrosoftProfileInBackground();
                appendLog(`[AUTH] Přihlášeno k Microsoft účtu: ${msName}`);
                showToast(`Přihlášeno jako ${msName}`, 'success');
                return;
            }
            await loginWithMicrosoft();
        });
    }

    if (btnHeroOfflineTest) {
        btnHeroOfflineTest.addEventListener('click', async () => {
            await activateOfflineTestAccount();
        });
    }

    if (authMicrosoftBtn) {
        authMicrosoftBtn.addEventListener('click', async () => {
            if (currentConfig.authType === 'microsoft' && isUserAuthenticated(currentConfig)) {
                return;
            }
            const msAcc = currentConfig.microsoftAccount;
            const msName = msAcc?.name || msAcc?.username;
            if (msAcc && msName) {
                currentConfig.authType = 'microsoft';
                currentConfig.accountType = 'microsoft';
                currentConfig.username = msName;
                await window.api.saveConfig({
                    authType: 'microsoft',
                    accountType: 'microsoft',
                    username: msName
                });
                updateUserUI(msName, 'microsoft', msAcc.skinUrl);
                syncMicrosoftProfileInBackground();
                appendLog(`[AUTH] Přepnuto zpět na Microsoft účet: ${msName}`);
                showToast(`Aktivován Microsoft účet: ${msName}`, 'success');
                return;
            }
            await loginWithMicrosoft();
        });
    }

    const btnSwitchMicrosoftAccount = document.getElementById('btnSwitchMicrosoftAccount');
    if (btnSwitchMicrosoftAccount) {
        btnSwitchMicrosoftAccount.addEventListener('click', loginWithMicrosoft);
    }

    // Offline Testing Switcher
    if (authOfflineBtn) {
        authOfflineBtn.addEventListener('click', async () => {
            if (currentConfig.authType === 'offline' && isUserAuthenticated(currentConfig)) {
                return;
            }
            await activateOfflineTestAccount();
        });
    }
