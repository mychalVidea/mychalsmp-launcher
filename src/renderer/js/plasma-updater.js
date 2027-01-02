/**
 * MYCHAL SMP Launcher (SMPClient) — Apple HomeView Volumetric Plasma & Auto-Updater
 */

    // ── GitHub Auto-Update Service ──────────────────────────────────────────
    let pendingUpdateData = null;

    async function checkLauncherUpdates(silent = true) {
        const chip = document.getElementById('updateChip');
        const updateText = document.getElementById('updateText');
        try {
            const update = await window.api.checkForUpdates();
            const versionStatus = document.getElementById('launcherVersionStatus');
            if (versionStatus && update && update.currentVersion) {
                versionStatus.innerHTML = `Nainstalovaná verze: <strong>v${update.currentVersion}</strong>${update.hasUpdate ? ` • <span style="color: #4ade80; font-weight: 600;">Dostupná nová verze v${update.latestVersion}</span>` : ' • <span style="color: #94a3b8;">Aktuální</span>'}`;
            }

            if (update && update.hasUpdate) {
                pendingUpdateData = update;
                if (chip) {
                    chip.style.display = 'flex';
                    if (updateText) updateText.textContent = `Nová verze v${update.latestVersion}`;
                }
                if (!silent) {
                    openUpdateModal(update);
                }
            } else {
                if (chip) chip.style.display = 'none';
                if (!silent) {
                    showToast('Launcher je aktuální (verze v' + (update?.currentVersion || '1.4.7') + ')', 'info');
                }
            }
            return update;
        } catch (e) {
            console.error('[AUTO-UPDATE] Kontrola aktualizací selhala:', e);
            throw e;
        }
    }

    const updateModal = document.getElementById('updateModal');
    const updateModalCard = updateModal ? updateModal.querySelector('.update-modal-card') : null;
    const updateProgressContainer = document.getElementById('updateProgressContainer');
    const updatePlasmaCanvas = document.getElementById('updatePlasmaCanvas');
    const updateProgressBar = document.getElementById('updateProgressBar');
    const updateProgressText = document.getElementById('updateProgressText');
    const updateProgressSize = document.getElementById('updateProgressSize');
    const updateCountdownContainer = null;
    const updateRestartFooter = document.getElementById('updateRestartFooter');
    const updateModalFoot = document.getElementById('updateModalFoot');
    const updateSplashMin = document.getElementById('updateSplashMin');
    const updateSplashClose = document.getElementById('updateSplashClose');
    if (updateSplashMin) updateSplashMin.addEventListener('click', () => window.api?.minimizeWindow?.());
    if (updateSplashClose) updateSplashClose.addEventListener('click', () => window.api?.closeWindow?.());

    function enterUpdatingFullscreenMode() {
        document.body.classList.add('is-launcher-updating');
        if (updateModal) {
            updateModal.classList.add('is-updating-fullscreen', 'titlebar-drag');
            updateModal.setAttribute('data-tauri-drag-region', '');
        }
        if (updateModalCard) updateModalCard.classList.add('is-updating-stage');
        if (typeof disposeSkinViewerSafely === 'function') {
            disposeSkinViewerSafely('hero');
            disposeSkinViewerSafely('character');
        }
        if (typeof stopNetworkStatusPolling === 'function') {
            stopNetworkStatusPolling();
        }
    }

    function exitUpdatingFullscreenMode() {
        const wasFullscreen = document.body.classList.contains('is-launcher-updating');
        document.body.classList.remove('is-launcher-updating');
        if (updateModal) {
            updateModal.classList.remove('is-updating-fullscreen', 'titlebar-drag');
            updateModal.removeAttribute('data-tauri-drag-region');
        }
        if (updateModalCard) updateModalCard.classList.remove('is-updating-stage');
        if (wasFullscreen && typeof resumeLauncherBackgroundActivity === 'function') {
            resumeLauncherBackgroundActivity();
        }
    }

    let isUpdatingCurrently = false;
    let visualUpdatePct = 0;
    let targetUpdatePct = 0;
    let visualPlasmaSuccessBlend = 0;
    let targetPlasmaSuccessBlend = 0;
    let updateRestartTimer = null;
    let updateLiquidRaf = null;
    let updatePlasmaLoopActive = false;

    // Volumetric 300x300 Apple HomeView plasma: orbiting radial nebula clouds + continuous additive arcs,
    // diffused smoothly on GPU via CSS filter: blur(15px) saturate(1.36) across WebKitGTK, WebView2, Firefox & Chrome at 60+ FPS.
    function renderPlasmaFrameOnCanvas(canvas, pctValue, nowMs, paletteMode = 'default') {
        if (!canvas) return;
        if (canvas.width === 0 || canvas.height === 0) {
            canvas.width = 300;
            canvas.height = 300;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const w = canvas.width;
        const h = canvas.height;
        const cx = w * 0.5;
        const cy = h * 0.5;
        const scale = Math.min(w, h) / 300;
        const t = nowMs * 0.001;
        const progressNorm = Math.max(0.08, Math.min(1, (Number(pctValue) || 0) / 100));
        const intensity = 0.74 + progressNorm * 0.34;

        ctx.clearRect(0, 0, w, h);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        const isErr = paletteMode === 'error';
        const successMix = isErr
            ? 0
            : (paletteMode === 'success'
                ? 1
                : (typeof paletteMode === 'number' ? Math.max(0, Math.min(1, paletteMode)) : 0));
        const lerpRgb = (a, b, m) => [
            Math.round(a[0] + (b[0] - a[0]) * m),
            Math.round(a[1] + (b[1] - a[1]) * m),
            Math.round(a[2] + (b[2] - a[2]) * m)
        ];

        const cPrimary = isErr
            ? [245, 21, 21]
            : lerpRgb([10, 103, 229], [33, 222, 0], successMix);
        const cSecondary = isErr
            ? [252, 165, 165]
            : lerpRgb([56, 189, 248], [134, 239, 172], successMix);
        const cDeep = isErr
            ? [185, 28, 28]
            : lerpRgb([29, 78, 216], [16, 185, 129], successMix);

        // 1. Billowing volumetric outer nebula clouds (orbit + radius <= 142*scale so CSS blur never clips at canvas edge)
        const clouds = [
            { rgb: cPrimary, angle: t * 0.72 + 0.4, orbit: 78 * scale, radius: 62 * scale, alpha: 0.62 * intensity },
            { rgb: cDeep, angle: t * 0.52 + 2.5, orbit: 80 * scale, radius: 62 * scale, alpha: 0.50 * intensity },
            { rgb: cSecondary, angle: -t * 0.61 + 4.3, orbit: 78 * scale, radius: 56 * scale, alpha: 0.44 * intensity },
            {
                rgb: isErr ? [245, 21, 21] : [33, 222, 0],
                angle: t * 0.66 + 1.15,
                orbit: 80 * scale,
                radius: 54 * scale,
                alpha: isErr ? 0.25 : Math.min(0.58, 0.12 + progressNorm * 0.28 + successMix * 0.22)
            }
        ];

        for (let i = 0; i < clouds.length; i++) {
            const cl = clouds[i];
            if (cl.alpha <= 0.01) continue;
            const bx = cx + Math.cos(cl.angle) * cl.orbit;
            const by = cy + Math.sin(cl.angle) * cl.orbit;
            const grad = ctx.createRadialGradient(bx, by, 0, bx, by, cl.radius);
            const [rC, gC, bC] = cl.rgb;
            grad.addColorStop(0, `rgba(${rC}, ${gC}, ${bC}, ${cl.alpha.toFixed(3)})`);
            grad.addColorStop(0.45, `rgba(${rC}, ${gC}, ${bC}, ${(cl.alpha * 0.42).toFixed(3)})`);
            grad.addColorStop(1, `rgba(${rC}, ${gC}, ${bC}, 0)`);
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(bx, by, cl.radius, 0, Math.PI * 2);
            ctx.fill();
        }

        // 2. Smooth continuous tapered volumetric plasma ribbons & ice-white crescent crest
        const ribbons = [
            { rgb: cPrimary, speed: 0.92, phase: 0.0, r: 88 * scale, span: 4.5, width: 28 * scale, alpha: 0.42 * intensity, wobble: 6.0 * scale },
            { rgb: cSecondary, speed: -0.68, phase: 1.9, r: 89 * scale, span: 3.1, width: 20 * scale, alpha: 0.54 * intensity, wobble: 5.5 * scale },
            {
                rgb: paletteMode === 'error' ? [248, 113, 113] : [33, 222, 0],
                speed: 0.74,
                phase: 2.7,
                r: 91 * scale,
                span: 2.3,
                width: 22 * scale,
                alpha: paletteMode === 'success' ? 0.52 : (0.14 + progressNorm * 0.22),
                wobble: 5.0 * scale
            },
            { rgb: [186, 230, 253], speed: 1.24, phase: 0.0, r: 88 * scale, span: 2.1, width: 13 * scale, alpha: 0.72 * intensity, wobble: 3.5 * scale },
            { rgb: [255, 255, 255], speed: 1.24, phase: 0.32, r: 88 * scale, span: 1.25, width: 8.5 * scale, alpha: 0.92 * intensity, wobble: 2.8 * scale }
        ];

        const segs = 26;
        ctx.lineCap = 'round';
        for (let i = 0; i < ribbons.length; i++) {
            const rb = ribbons[i];
            if (rb.alpha <= 0.01) continue;
            const headAngle = t * rb.speed + rb.phase;
            const [rCol, gCol, bCol] = rb.rgb;

            for (let s = 0; s < segs; s++) {
                const f0 = s / segs;
                const f1 = (s + 1) / segs;
                const a0 = headAngle - (1 - f0) * rb.span;
                const a1Seg = headAngle - (1 - f1) * rb.span;
                const rad = rb.r + Math.sin(((a0 + a1Seg) * 0.5) * 2 + t * 2.0 + i) * rb.wobble;
                const env = Math.sin(f1 * Math.PI * 0.9);

                ctx.strokeStyle = `rgba(${rCol}, ${gCol}, ${bCol}, ${(rb.alpha * env).toFixed(3)})`;
                ctx.lineWidth = Math.max(1.5, rb.width * (0.3 + env * 0.78));
                ctx.beginPath();
                ctx.arc(cx, cy, rad, a0, a1Seg);
                ctx.stroke();
            }
        }

        ctx.restore();
    }

    function renderPlasmaFrame(nowMs) {
        renderPlasmaFrameOnCanvas(updatePlasmaCanvas, visualUpdatePct, nowMs, visualPlasmaSuccessBlend);
    }

    function clearUpdateRestartState() {
        if (updateRestartTimer) {
            clearInterval(updateRestartTimer);
            updateRestartTimer = null;
        }
        targetPlasmaSuccessBlend = 0;
        visualPlasmaSuccessBlend = 0;
        if (updateProgressContainer) {
            updateProgressContainer.classList.remove('is-restart-stage');
        }
        if (updateRestartFooter) {
            updateRestartFooter.setAttribute('aria-hidden', 'true');
        }
    }

    function enterUpdateRestartStage({ countdownSec = 3, onRestart, keepLoopOnZero = false } = {}) {
        clearUpdateRestartState();
        targetPlasmaSuccessBlend = 1;
        setAppleUpdateStageState(100, 'Nová verze je připravena', `Restartuji SMPClient za ${countdownSec} s`);
        if (updateProgressContainer) {
            updateProgressContainer.classList.add('is-restart-stage');
        }
        if (updateRestartFooter) {
            updateRestartFooter.setAttribute('aria-hidden', 'false');
        }

        let countdown = countdownSec;
        let isRestarting = false;
        const triggerRestart = async () => {
            if (isRestarting) return;
            isRestarting = true;
            if (updateRestartTimer) {
                clearInterval(updateRestartTimer);
                updateRestartTimer = null;
            }
            if (typeof onRestart === 'function') {
                await onRestart(() => { isRestarting = false; });
            }
        };

        const btnRestartNow = document.getElementById('btnRestartNow');
        if (btnRestartNow) {
            btnRestartNow.onclick = () => triggerRestart();
        }

        updateRestartTimer = setInterval(async () => {
            countdown--;
            if (countdown <= 0) {
                if (!keepLoopOnZero && updateProgressSize) {
                    updateProgressSize.textContent = 'Restartuji SMPClient...';
                }
                await triggerRestart();
                return;
            }
            if (updateProgressSize) {
                updateProgressSize.textContent = `Restartuji SMPClient za ${countdown} s`;
            }
        }, 1000);
    }

    function applyLiquidVisualPct(pct) {
        if (!updateProgressContainer) return;
        const clamped = Math.max(0, Math.min(100, pct));
        updateProgressContainer.style.setProperty('--update-fill', `${clamped.toFixed(2)}%`);
        const glowAlpha = (0.42 + (clamped / 100) * 0.56).toFixed(3);
        updateProgressContainer.style.setProperty('--update-glow-alpha', glowAlpha);
        if (updateProgressBar) updateProgressBar.style.width = `${clamped.toFixed(1)}%`;
    }

    function stepLiquidUpdateAnimation(nowMs) {
        updateLiquidRaf = null;
        const diff = targetUpdatePct - visualUpdatePct;
        if (Math.abs(diff) < 0.12) {
            visualUpdatePct = targetUpdatePct;
        } else {
            visualUpdatePct += diff * 0.16;
        }

        const blendDiff = targetPlasmaSuccessBlend - visualPlasmaSuccessBlend;
        if (Math.abs(blendDiff) < 0.01) {
            visualPlasmaSuccessBlend = targetPlasmaSuccessBlend;
        } else {
            visualPlasmaSuccessBlend += blendDiff * 0.16;
        }

        applyLiquidVisualPct(visualUpdatePct);

        if (updatePlasmaLoopActive && updateProgressContainer && updateProgressContainer.style.display !== 'none') {
            renderPlasmaFrame(nowMs || performance.now());
            updateLiquidRaf = requestAnimationFrame(stepLiquidUpdateAnimation);
        }
    }

    function stopAppleUpdatePlasmaLoop() {
        updatePlasmaLoopActive = false;
        if (updateLiquidRaf) {
            cancelAnimationFrame(updateLiquidRaf);
            updateLiquidRaf = null;
        }
    }

    function setAppleUpdateStageState(pct, headline, meta, immediate = false) {
        targetUpdatePct = Math.max(0, Math.min(100, Number(pct) || 0));
        if (updateProgressText && headline) {
            updateProgressText.textContent = headline;
        }
        if (updateProgressSize && meta !== undefined) {
            updateProgressSize.textContent = meta;
        }
        if (immediate) {
            visualUpdatePct = targetUpdatePct;
            visualPlasmaSuccessBlend = targetPlasmaSuccessBlend;
            applyLiquidVisualPct(visualUpdatePct);
            if (!updatePlasmaLoopActive) return;
        } else {
            updatePlasmaLoopActive = true;
        }
        if (!updateLiquidRaf) {
            updateLiquidRaf = requestAnimationFrame(stepLiquidUpdateAnimation);
        }
    }

    let demoUpdateTimers = [];
    window.demoUpdateAnimation = function demoUpdateAnimation(loop = false) {
        demoUpdateTimers.forEach(t => { clearTimeout(t); });
        demoUpdateTimers = [];
        clearUpdateRestartState();
        const splash = document.getElementById('bootSplash');
        if (splash) splash.style.display = 'none';
        if (!updateModal || !updateProgressContainer) return;

        const title = document.getElementById('updateModalTitle');
        const desc = document.getElementById('updateModalDesc');
        const notes = document.getElementById('updateReleaseNotes');
        const notesBox = document.getElementById('updateReleaseNotesBox');

        if (title) title.textContent = 'Stahování aktualizace';
        if (desc) desc.style.display = 'none';
        if (notes) notes.style.display = 'none';
        if (notesBox) notesBox.style.display = 'none';
        if (updateModalFoot) updateModalFoot.style.display = 'none';

        updateModal.style.display = 'flex';
        enterUpdatingFullscreenMode();
        updateProgressContainer.style.display = 'flex';
        visualUpdatePct = 0;
        setAppleUpdateStageState(4, 'Připravuji aktualizaci', 'Příprava • 4 %');

        const totalMb = 14.2;
        const schedule = [
            [700, 12, 'Připravuji aktualizaci', 'Příprava • 12 %'],
            [1400, 24, 'Stahuji aktualizaci', `24 %  •  ${(totalMb * 0.24).toFixed(1)} MB / ${totalMb} MB`],
            [2000, 41, 'Stahuji aktualizaci', `41 %  •  ${(totalMb * 0.41).toFixed(1)} MB / ${totalMb} MB`],
            [2600, 58, 'Stahuji aktualizaci', `58 %  •  ${(totalMb * 0.58).toFixed(1)} MB / ${totalMb} MB`],
            [3200, 76, 'Stahuji aktualizaci', `76 %  •  ${(totalMb * 0.76).toFixed(1)} MB / ${totalMb} MB`],
            [3800, 90, 'Stahuji aktualizaci', `90 %  •  ${(totalMb * 0.90).toFixed(1)} MB / ${totalMb} MB`],
            [4400, 95, 'Instaluji aktualizaci', '95 %  •  Rozbalování'],
            [5200, 100, 'Aktualizace připravena', '100 %']
        ];

        for (const [delay, pct, text, meta] of schedule) {
            demoUpdateTimers.push(setTimeout(() => {
                setAppleUpdateStageState(pct, text, meta);
            }, delay));
        }

        demoUpdateTimers.push(setTimeout(() => {
            enterUpdateRestartStage({
                countdownSec: 3,
                keepLoopOnZero: !!loop,
                onRestart: () => {
                    if (loop) {
                        window.demoUpdateAnimation(true);
                    } else {
                        clearUpdateRestartState();
                        stopAppleUpdatePlasmaLoop();
                        updateProgressContainer.style.display = 'none';
                        updateModal.style.display = 'none';
                        exitUpdatingFullscreenMode();
                    }
                }
            });
        }, 5900));
    };

    if (window.location.search.includes('demoUpdate=')) {
        setTimeout(() => {
            window.demoUpdateAnimation(window.location.search.includes('demoUpdate=loop'));
        }, 250);
    }

    // Příjem průběžných dat o stahování a instalaci aktualizace
    if (window.api && window.api.onUpdateProgress) {
        window.api.onUpdateProgress((data) => {
            if (!updateProgressContainer) return;
            updateProgressContainer.style.display = 'flex';
            if (updateModalCard) updateModalCard.classList.add('is-updating-stage');

            if (data.status === 'downloading') {
                const rawPct = data.percent || 0;
                const pct = calculatePerceptualProgress(rawPct);
                const headline = data.isDiff ? 'Stahuji rychlý balíček' : 'Stahuji aktualizaci';
                let sizeMeta = `${pct} %`;
                if (data.total) {
                    if (data.total < 1048576) {
                        const curKb = Math.round(data.current / 1024);
                        const totKb = Math.round(data.total / 1024);
                        sizeMeta = `${pct} %  •  ${curKb} KB / ${totKb} KB`;
                    } else {
                        const curMb = (data.current / 1048576).toFixed(1);
                        const totMb = (data.total / 1048576).toFixed(1);
                        sizeMeta = `${pct} %  •  ${curMb} MB / ${totMb} MB`;
                    }
                }
                setAppleUpdateStageState(pct, headline, sizeMeta);
            } else if (data.status === 'extracting') {
                const pct = Math.max(92, calculatePerceptualProgress(data.percent || 94));
                setAppleUpdateStageState(pct, 'Instaluji aktualizaci', `${pct} %  •  Rozbalování`);
            } else if (data.status === 'installing') {
                setAppleUpdateStageState(100, 'Aktualizace připravena', '100 %');
            }
        });
    }

    function openUpdateModal(update) {
        const modal = document.getElementById('updateModal');
        const title = document.getElementById('updateModalTitle');
        const desc = document.getElementById('updateModalDesc');
        const notes = document.getElementById('updateReleaseNotes');
        if (!modal) return;

        if (title) title.textContent = `Aktualizace v${update.latestVersion || ''}`;
        if (desc) {
            desc.textContent = `K dispozici je verze v${update.latestVersion || ''} (nainstalováno: v${update.currentVersion || '1.0.0'}).`;
            desc.style.display = 'block';
        }

        const notesBox = document.getElementById('updateReleaseNotesBox');
        if (notes && update.releaseNotes) {
            let cleanNotes = String(update.releaseNotes).trim();
            if (cleanNotes.startsWith('**Full Changelog**:') || cleanNotes.includes('/compare/')) {
                cleanNotes = cleanNotes.replace(/\*\*Full Changelog\*\*:[^\n]*/gi, '').trim();
            }
            if (cleanNotes) {
                notes.textContent = cleanNotes;
                notes.style.display = 'block';
                if (notesBox) notesBox.style.display = 'block';
            } else {
                notes.textContent = 'Aktualizace a vylepšení launcheru.';
                notes.style.display = 'block';
                if (notesBox) notesBox.style.display = 'block';
            }
        } else if (notes) {
            notes.style.display = 'none';
            if (notesBox) notesBox.style.display = 'none';
        }

        // Reset progress, icon & countdown
        const iconWrap = document.getElementById('updateModalIconWrap');
        if (iconWrap) {
            iconWrap.innerHTML = `<svg class="ui-icon-svg ui-icon-svg--lg ui-icon-svg--blue" viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>`;
        }
        exitUpdatingFullscreenMode();
        clearUpdateRestartState();
        stopAppleUpdatePlasmaLoop();
        if (updateProgressContainer) updateProgressContainer.style.display = 'none';
        setAppleUpdateStageState(0, 'Připravuji aktualizaci', '0 %', true);
        if (updateModalFoot) updateModalFoot.style.display = 'flex';

        const btnConfirm = document.getElementById('btnConfirmUpdate');
        if (btnConfirm) {
            btnConfirm.disabled = false;
            btnConfirm.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Aktualizovat</span>';
        }

        modal.style.display = 'flex';
    }

    function closeUpdateModal() {
        if (isUpdatingCurrently) return;
        clearUpdateRestartState();
        stopAppleUpdatePlasmaLoop();
        exitUpdatingFullscreenMode();
        const modal = document.getElementById('updateModal');
        if (modal) modal.style.display = 'none';
    }

    const updateChip = document.getElementById('updateChip');
    if (updateChip) {
        updateChip.addEventListener('click', () => {
            if (pendingUpdateData) {
                openUpdateModal(pendingUpdateData);
            }
        });
    }

    const btnUpdateChip = document.getElementById('btnUpdateChip');
    if (btnUpdateChip) {
        btnUpdateChip.addEventListener('click', (e) => {
            e.stopPropagation();
            if (pendingUpdateData) {
                openUpdateModal(pendingUpdateData);
            }
        });
    }

    const btnManualCheckUpdate = document.getElementById('btnManualCheckUpdate');
    if (btnManualCheckUpdate) {
        let isCheckingUpdates = false;
        btnManualCheckUpdate.addEventListener('click', async () => {
            if (isCheckingUpdates) return;
            if (btnManualCheckUpdate.classList.contains('is-available') && pendingUpdateData) {
                openUpdateModal(pendingUpdateData);
                return;
            }

            isCheckingUpdates = true;
            const updateCard = btnManualCheckUpdate.closest('.update-checker-card');
            const origHTML = `
                <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24">
                    <path d="M4.93 4.93a10 10 0 0 1 14.14 0M19.07 19.07a10 10 0 0 1-14.14 0"></path>
                    <path d="M7.76 7.76a6 6 0 0 1 8.48 0M16.24 16.24a6 6 0 0 1-8.48 0"></path>
                    <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"></circle>
                </svg>
                <span>Zkontrolovat</span>
            `;

            // Spustit signálovou kontrolu na řádku i tlačítku
            if (updateCard) updateCard.classList.add('card-is-checking');
            btnManualCheckUpdate.classList.remove('is-success', 'is-error', 'is-available');
            btnManualCheckUpdate.classList.add('is-checking');
            btnManualCheckUpdate.innerHTML = `
                <span class="signal-bars" aria-hidden="true">
                    <span></span><span></span><span></span>
                </span>
                <span>Ověřuji...</span>
            `;

            try {
                const [update] = await Promise.all([
                    checkLauncherUpdates(true),
                    new Promise((resolve) => setTimeout(resolve, 1100))
                ]);

                if (updateCard) updateCard.classList.remove('card-is-checking');
                btnManualCheckUpdate.classList.remove('is-checking');

                if (update && update.hasUpdate) {
                    btnManualCheckUpdate.classList.add('is-available');
                    btnManualCheckUpdate.innerHTML = `
                        <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                            <polyline points="7 10 12 15 17 10"></polyline>
                            <line x1="12" y1="15" x2="12" y2="3"></line>
                        </svg>
                        <span>Aktualizovat</span>
                    `;
                    setTimeout(() => {
                        if (pendingUpdateData) openUpdateModal(pendingUpdateData);
                    }, 450);
                } else {
                    btnManualCheckUpdate.classList.add('is-success');
                    btnManualCheckUpdate.innerHTML = `
                        <svg class="ui-icon-svg ui-icon-svg--xs checkmark-spring" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="20 6 9 17 4 12"></polyline>
                        </svg>
                        <span>Aktuální</span>
                    `;
                    const versionStatus = document.getElementById('launcherVersionStatus');
                    if (versionStatus && update && update.currentVersion) {
                        versionStatus.innerHTML = `Verze <strong>v${update.currentVersion}</strong> <span class="update-status-sep">·</span> <span class="update-status-fresh">Aktuální</span>`;
                    }

                    setTimeout(() => {
                        btnManualCheckUpdate.classList.remove('is-success');
                        btnManualCheckUpdate.innerHTML = origHTML;
                        isCheckingUpdates = false;
                    }, 2400);
                    return;
                }
            } catch (err) {
                if (updateCard) updateCard.classList.remove('card-is-checking');
                btnManualCheckUpdate.classList.remove('is-checking');
                btnManualCheckUpdate.classList.add('is-error');
                btnManualCheckUpdate.innerHTML = `
                    <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="10"></circle>
                        <line x1="12" y1="8" x2="12" y2="12"></line>
                        <line x1="12" y1="16" x2="12.01" y2="16"></line>
                    </svg>
                    <span>Bez spojení</span>
                `;
                setTimeout(() => {
                    btnManualCheckUpdate.classList.remove('is-error');
                    btnManualCheckUpdate.innerHTML = origHTML;
                    isCheckingUpdates = false;
                }, 2400);
                return;
            }

            isCheckingUpdates = false;
        });
    }

    const btnCloseUpdateModal = document.getElementById('btnCloseUpdateModal');
    if (btnCloseUpdateModal) btnCloseUpdateModal.addEventListener('click', () => closeUpdateModal());

    const btnDismissUpdate = document.getElementById('btnDismissUpdate');
    if (btnDismissUpdate) btnDismissUpdate.addEventListener('click', () => closeUpdateModal());

    const btnConfirmUpdate = document.getElementById('btnConfirmUpdate');
    if (btnConfirmUpdate) {
        btnConfirmUpdate.addEventListener('click', async () => {
            if (!pendingUpdateData || isUpdatingCurrently) return;
            if (typeof autoSaveSettings === 'function') {
                await autoSaveSettings(true);
            }
            isUpdatingCurrently = true;
            btnConfirmUpdate.disabled = true;

            const title = document.getElementById('updateModalTitle');
            const desc = document.getElementById('updateModalDesc');
            const notes = document.getElementById('updateReleaseNotes');

            if (title) title.textContent = 'Stahování aktualizace';
            if (desc) desc.style.display = 'none';
            if (notes) notes.style.display = 'none';
            const notesBox = document.getElementById('updateReleaseNotesBox');
            if (notesBox) notesBox.style.display = 'none';
            if (updateModalFoot) updateModalFoot.style.display = 'none';

            enterUpdatingFullscreenMode();
            clearUpdateRestartState();
            if (updateProgressContainer) {
                updateProgressContainer.style.display = 'flex';
                setAppleUpdateStageState(8, 'Připravuji aktualizaci', 'Příprava • 8 %');
            }

            try {
                const assets = pendingUpdateData.assets || [];
                const tarAsset = assets.find(a => a.name === 'mychalsmp-launcher.tar.gz' || a.name.endsWith('.tar.gz'));
                const downloadUrl = pendingUpdateData.downloadUrl || (tarAsset ? tarAsset.downloadUrl : (assets[0] ? assets[0].downloadUrl : pendingUpdateData.releaseUrl));

                const res = await window.api.applyUpdate(downloadUrl);
                if (res && res.applied) {
                    setAppleUpdateStageState(100, 'Aktualizace připravena', '100 %');

                    // Plynulá prodleva 750 ms, aby si uživatel vychutnal doplnění loga i textu na 100 %
                    await new Promise(r => setTimeout(r, 750));

                    enterUpdateRestartStage({
                        countdownSec: 3,
                        onRestart: async (resetRestartFlag) => {
                            try {
                                await window.api.restartLauncher();
                            } catch (e) {
                                console.error('[UPDATER] Chyba restartu launcheru:', e);
                                showToast('Chyba při restartu launcheru: ' + (e.message || e), 'error');
                                isUpdatingCurrently = false;
                                resetRestartFlag();
                                clearUpdateRestartState();
                                stopAppleUpdatePlasmaLoop();
                                exitUpdatingFullscreenMode();
                                if (updateProgressContainer) updateProgressContainer.style.display = 'none';
                                if (updateModalFoot) updateModalFoot.style.display = 'flex';
                            }
                        }
                    });
                } else if (res && res.openedInBrowser) {
                    showToast('Odkaz na stažení byl otevřen v prohlížeči.', 'info');
                    isUpdatingCurrently = false;
                    closeUpdateModal();
                }
            } catch (err) {
                isUpdatingCurrently = false;
                showToast('Chyba při aktualizaci: ' + err.message, 'error');
                const title = document.getElementById('updateModalTitle');
                const desc = document.getElementById('updateModalDesc');
                clearUpdateRestartState();
                stopAppleUpdatePlasmaLoop();
                exitUpdatingFullscreenMode();
                if (title) title.textContent = 'Chyba aktualizace';
                if (desc) desc.style.display = 'block';
                if (updateProgressContainer) updateProgressContainer.style.display = 'none';
                if (updateModalFoot) updateModalFoot.style.display = 'flex';
                if (btnConfirmUpdate) {
                    btnConfirmUpdate.disabled = false;
                    btnConfirmUpdate.innerHTML = '<span><svg class="ui-icon-svg ui-icon-svg--sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg> Zkusit znovu</span>';
                }
            }
        });
    }

    function normalizeLauncherVersion(ver) {
        return String(ver || '').trim().replace(/^v/i, '');
    }

    function formatUpdateSizeMb(bytes) {
        return `${(Math.max(0, Number(bytes) || 0) / (1024 * 1024)).toFixed(1)} MB`;
    }

    async function runDiscordStyleBootUpdater() {
        const splash = document.getElementById('bootSplash');
        const bootPlasmaStage = document.getElementById('bootPlasmaStage');
        const bootPlasmaCanvas = document.getElementById('bootPlasmaCanvas');
        const fillEl = document.getElementById('bootSplashFill');
        const statusEl = document.getElementById('bootSplashStatus');
        const metaEl = document.getElementById('bootSplashMeta');
        const versionEl = document.getElementById('bootSplashVersion');
        const skipBtn = document.getElementById('bootSplashSkip');
        const minBtn = document.getElementById('bootSplashMin');
        const closeBtn = document.getElementById('bootSplashClose');

        // Start loading configuration/UI behind the splash immediately
        const configPromise = loadConfiguration().catch((e) => {
            console.error('Chyba při načítání konfigurace:', e);
        });

        let bootFlags = null;
        try {
            if (window.api && window.api.getBootFlags) {
                bootFlags = await window.api.getBootFlags();
                if (bootFlags && bootFlags.version) {
                    const bootVer = normalizeLauncherVersion(bootFlags.version);
                    if (versionEl) {
                        versionEl.textContent = `v${bootVer}`;
                    }
                    const versionStatus = document.getElementById('launcherVersionStatus');
                    if (versionStatus && bootVer) {
                        versionStatus.innerHTML = `Nainstalovaná verze: <strong>v${escapeHtml(bootVer)}</strong>`;
                    }
                }
            }
        } catch (_) { }

        if (bootFlags && bootFlags.hibernatedRestore) {
            if (splash) splash.style.display = 'none';
            bootSplashHandledUpdateCheck = true;
            await configPromise;
            if (bootFlags.activeTab && bootFlags.activeTab !== 'play' && typeof switchTab === 'function') {
                switchTab(bootFlags.activeTab);
            }
            if (typeof processPendingPostLaunchEvents === 'function') {
                await processPendingPostLaunchEvents();
            }
            resumeLauncherBackgroundActivity();
            if (typeof updateAllSegmentedIndicators === 'function') {
                updateAllSegmentedIndicators();
            }
            if (typeof window.maybeShowOnboardingWizard === 'function') {
                window.maybeShowOnboardingWizard();
            }
            return;
        }

        let bootVisualPct = 24;
        let bootTargetPct = 36;
        let bootMode = 'default';
        let bootPlasmaRaf = null;
        const stepBootPlasma = (nowMs) => {
            if (!splash || splash.style.display === 'none') {
                bootPlasmaRaf = null;
                return;
            }
            const diff = bootTargetPct - bootVisualPct;
            if (Math.abs(diff) < 0.15) {
                bootVisualPct = bootTargetPct;
            } else {
                bootVisualPct += diff * 0.14;
            }
            if (bootPlasmaStage) {
                bootPlasmaStage.style.setProperty('--update-fill', `${bootVisualPct.toFixed(1)}%`);
            }
            if (bootPlasmaCanvas) {
                renderPlasmaFrameOnCanvas(bootPlasmaCanvas, bootVisualPct, nowMs || performance.now(), bootMode);
            }
            bootPlasmaRaf = requestAnimationFrame(stepBootPlasma);
        };
        if (splash && bootPlasmaCanvas) {
            bootPlasmaRaf = requestAnimationFrame(stepBootPlasma);
        }

        if (minBtn) minBtn.addEventListener('click', () => window.api?.minimizeWindow?.());
        if (closeBtn) closeBtn.addEventListener('click', () => window.api?.closeWindow?.());

        if (!splash) {
            await configPromise;
            bootSplashHandledUpdateCheck = false;
            if (typeof window.maybeShowOnboardingWizard === 'function') {
                window.maybeShowOnboardingWizard();
            }
            return;
        }

        const bootStartedAt = Date.now();
        let bootSkipped = false;
        let isBootAutoUpdating = false;
        let splashDismissed = false;
        let activeTargetVersion = '';

        const setSplashState = (mode) => {
            splash.classList.remove('is-complete', 'is-error');
            if (fillEl) fillEl.classList.remove('is-complete', 'is-error');
            bootMode = 'default';
            if (mode === 'complete') {
                bootMode = 'success';
                splash.classList.add('is-complete');
                if (fillEl) fillEl.classList.add('is-complete');
            } else if (mode === 'error') {
                bootMode = 'error';
                splash.classList.add('is-error');
                if (fillEl) fillEl.classList.add('is-error');
            }
        };

        const setSplashProgress = (percent, indeterminate = false) => {
            if (indeterminate) {
                bootTargetPct = Math.max(bootTargetPct, 35);
            } else {
                const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
                bootTargetPct = clamped;
                if (fillEl) fillEl.style.width = `${clamped}%`;
            }
            if (fillEl) {
                if (indeterminate) {
                    fillEl.classList.add('is-indeterminate');
                } else {
                    fillEl.classList.remove('is-indeterminate');
                }
            }
        };

        const dismissBootSplash = async (delayMs = 0) => {
            if (splashDismissed) return;
            splashDismissed = true;
            clearTimeout(skipRevealTimer);
            if (skipBtn) skipBtn.style.display = 'none';

            await configPromise;

            if (delayMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, delayMs));
            } else {
                const elapsed = Date.now() - bootStartedAt;
                const minVisualMs = 160;
                if (elapsed < minVisualMs) {
                    await new Promise((resolve) => setTimeout(resolve, minVisualMs - elapsed));
                }
            }

            splash.classList.add('is-exiting');
            setTimeout(() => {
                if (bootPlasmaRaf) {
                    cancelAnimationFrame(bootPlasmaRaf);
                    bootPlasmaRaf = null;
                }
                if (bootPlasmaCanvas) {
                    bootPlasmaCanvas.width = 0;
                    bootPlasmaCanvas.height = 0;
                }
                splash.style.display = 'none';
                resumeLauncherBackgroundActivity();
                if (typeof updateAllSegmentedIndicators === 'function') {
                    updateAllSegmentedIndicators();
                }
                if (typeof window.maybeShowOnboardingWizard === 'function') {
                    window.maybeShowOnboardingWizard();
                }
            }, 220);
        };

        const skipRevealTimer = setTimeout(() => {
            if (!isBootAutoUpdating && !splashDismissed && skipBtn) {
                skipBtn.style.display = 'inline-flex';
            }
        }, 3500);

        if (skipBtn) {
            skipBtn.addEventListener('click', () => {
                if (isBootAutoUpdating || splashDismissed) return;
                bootSkipped = true;
                if (statusEl) statusEl.textContent = 'Spouštím SMPClient...';
                if (metaEl) metaEl.textContent = '';
                setSplashProgress(100, false);
                dismissBootSplash();
            });
        }

        // Listen for live Tauri update-progress events while applying startup update
        if (window.api && window.api.onUpdateProgress) {
            window.api.onUpdateProgress((data) => {
                if (!isBootAutoUpdating || splashDismissed || !data) return;
                const pct = Math.max(0, Math.min(100, Math.round(Number(data.percent) || 0)));

                if (data.status === 'downloading') {
                    setSplashProgress(Math.max(4, pct), false);
                    if (statusEl) {
                        statusEl.textContent = activeTargetVersion
                            ? `Stahuji aktualizaci v${activeTargetVersion}...`
                            : 'Stahuji aktualizaci...';
                    }
                    if (metaEl) {
                        const cur = formatUpdateSizeMb(data.current);
                        if (Number(data.total) > 1) {
                            metaEl.textContent = `${cur} / ${formatUpdateSizeMb(data.total)} · ${pct}%`;
                        } else {
                            metaEl.textContent = cur;
                        }
                    }
                } else if (data.status === 'extracting') {
                    setSplashProgress(94, false);
                    if (statusEl) statusEl.textContent = 'Rozbaluji a instaluji aktualizaci...';
                    if (metaEl) metaEl.textContent = '94%';
                } else if (data.status === 'installing') {
                    setSplashState('complete');
                    setSplashProgress(100, false);
                    if (statusEl) statusEl.textContent = 'Aktualizace je připravena! Restartuji...';
                    if (metaEl) metaEl.textContent = activeTargetVersion ? `v${activeTargetVersion}` : '100%';
                }
            });
        }

        let update = null;
        if (window.api && window.api.checkForUpdates) {
            try {
                // Rychlý boot: na GitHub API čekáme max 1.4 s; pokud odpoví pomaleji,
                // UI se ihned otevře a kontrola aktualizace dojede tiše na pozadí.
                const updatePromise = window.api.checkForUpdates().catch(() => null);
                const TIMEOUT_SENTINEL = Symbol('boot-update-timeout');
                const raced = await Promise.race([
                    updatePromise,
                    new Promise((resolve) => setTimeout(() => resolve(TIMEOUT_SENTINEL), 1400)),
                ]);
                if (raced === TIMEOUT_SENTINEL) {
                    updatePromise.then((lateUpdate) => {
                        if (!lateUpdate) return;
                        const lateVer = normalizeLauncherVersion(lateUpdate.latestVersion);
                        const curVer = normalizeLauncherVersion(lateUpdate.currentVersion || bootFlags?.version);
                        const lateChip = document.getElementById('updateChip');
                        const lateText = document.getElementById('updateText');
                        const verStatus = document.getElementById('launcherVersionStatus');
                        if (lateUpdate.hasUpdate) {
                            pendingUpdateData = lateUpdate;
                            if (lateChip) {
                                lateChip.style.display = 'flex';
                                if (lateText) lateText.textContent = `Nová verze v${lateVer}`;
                            }
                            if (verStatus && curVer) {
                                verStatus.innerHTML = `Nainstalovaná verze: <strong>v${escapeHtml(curVer)}</strong> • <span style="color:#60a5fa;">Dostupná v${escapeHtml(lateVer)}</span>`;
                            }
                        } else if (verStatus && curVer) {
                            verStatus.innerHTML = `Nainstalovaná verze: <strong>v${escapeHtml(curVer)}</strong> • <span style="color: #94a3b8;">Aktuální</span>`;
                        }
                    }).catch(() => { });
                    update = null;
                } else {
                    update = raced;
                }
            } catch (_) {
                update = null;
            }
        }

        if (bootSkipped || splashDismissed) return;

        // Sync topbar update chip state smoothly with boot check result
        const chip = document.getElementById('updateChip');
        const latestVer = normalizeLauncherVersion(update?.latestVersion);
        const currentVer = normalizeLauncherVersion(update?.currentVersion || bootFlags?.version);
        if (versionEl && currentVer && !update?.hasUpdate) {
            versionEl.textContent = `v${currentVer}`;
        }

        const versionStatus = document.getElementById('launcherVersionStatus');
        if (update && update.hasUpdate) {
            pendingUpdateData = update;
            if (chip) chip.style.display = 'flex';
            if (versionStatus && currentVer) {
                versionStatus.innerHTML = `Nainstalovaná verze: <strong>v${escapeHtml(currentVer)}</strong> • <span style="color:#60a5fa;">Dostupná v${escapeHtml(latestVer)}</span>`;
            }
        } else {
            if (chip) chip.style.display = 'none';
            if (versionStatus && currentVer) {
                versionStatus.innerHTML = `Nainstalovaná verze: <strong>v${escapeHtml(currentVer)}</strong>${update ? ' • <span style="color: #94a3b8;">Aktuální</span>' : ''}`;
            }
        }

        const postUpdateTag = normalizeLauncherVersion(bootFlags?.postUpdateTag);
        const blockedByPostUpdateGuard = Boolean(
            bootFlags?.isPostUpdate && (!postUpdateTag || !latestVer || postUpdateTag === latestVer)
        );
        const canAutoUpdate = Boolean(
            update &&
            update.hasUpdate &&
            update.downloadUrl &&
            !blockedByPostUpdateGuard
        );

        if (canAutoUpdate) {
            isBootAutoUpdating = true;
            isUpdatingCurrently = true;
            activeTargetVersion = latestVer;
            clearTimeout(skipRevealTimer);
            if (skipBtn) skipBtn.style.display = 'none';

            if (versionEl && currentVer && latestVer) {
                versionEl.innerHTML = `
                    <span>v${escapeHtml(currentVer)}</span>
                    <svg class="ui-icon-svg ui-icon-svg--xs" viewBox="0 0 24 24" aria-hidden="true" style="stroke:#0a67e5;">
                        <polyline points="9 18 15 12 9 6"></polyline>
                    </svg>
                    <span class="smp-boot-version-new">v${escapeHtml(latestVer)}</span>
                `;
            }
            if (statusEl) statusEl.textContent = `Nalezena aktualizace v${latestVer}...`;
            if (metaEl) metaEl.textContent = 'Připravuji stahování...';
            setSplashProgress(4, false);

            try {
                const res = await window.api.applyUpdate(update.downloadUrl);
                if (res && res.applied) {
                    setSplashState('complete');
                    setSplashProgress(100, false);
                    if (statusEl) statusEl.textContent = 'Aktualizace nainstalována! Restartuji SMPClient...';
                    if (metaEl) metaEl.textContent = `v${latestVer}`;

                    await new Promise((resolve) => setTimeout(resolve, 480));
                    await window.api.restartLauncher(latestVer);
                    return;
                }

                const errMsg = res?.error || 'Instalaci aktualizace se nepodařilo dokončit.';
                setSplashState('error');
                setSplashProgress(100, false);
                if (statusEl) statusEl.textContent = 'Aktualizaci se nepodařilo nainstalovat';
                if (metaEl) metaEl.textContent = 'Spouštím aktuální verzi...';
                isUpdatingCurrently = false;
                isBootAutoUpdating = false;
                await dismissBootSplash(1100);
                showToast(`Automatická aktualizace selhala: ${errMsg}`, 'error');
                return;
            } catch (err) {
                setSplashState('error');
                setSplashProgress(100, false);
                if (statusEl) statusEl.textContent = 'Chyba při aktualizaci';
                if (metaEl) metaEl.textContent = 'Spouštím aktuální verzi...';
                isUpdatingCurrently = false;
                isBootAutoUpdating = false;
                await dismissBootSplash(1100);
                showToast(`Chyba aktualizace: ${err?.message || err}`, 'error');
                return;
            }
        }

        if (window.location.search.includes('demoBoot=')) {
            const steps = [
                [0, 18, 'default', 'Kontroluji aktualizace', 'v1.9.3'],
                [1100, 46, 'default', 'Stahuji aktualizaci', '46 % • 6.5 MB / 14.2 MB'],
                [2300, 88, 'default', 'Instaluji aktualizaci', '88 % • Rozbalování'],
                [3500, 100, 'complete', 'Restartuji SMPClient', '100 %']
            ];
            for (const [d, pct, stateMode, st, mt] of steps) {
                setTimeout(() => {
                    if (splashDismissed) return;
                    setSplashState(stateMode);
                    setSplashProgress(pct, false);
                    if (statusEl) statusEl.textContent = st;
                    if (metaEl) metaEl.textContent = mt;
                }, d);
            }
            if (!window.location.search.includes('demoBoot=loop')) {
                setTimeout(() => dismissBootSplash(0), 5000);
            }
            return;
        }

        // No update / offline / post-update pass-through
        setSplashState('complete');
        setSplashProgress(100, false);
        if (statusEl) {
            statusEl.textContent = update?.offline
                ? 'Offline režim — spouštím SMPClient...'
                : 'Klient je připraven';
        }
        if (metaEl) metaEl.textContent = '';

        await dismissBootSplash(0);
    }
