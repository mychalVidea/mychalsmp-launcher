/**
 * MYCHAL SMP Launcher (SMPClient) — Tauri v2 Native Rust IPC Bridge
 *
 * 1:1 drop-in náhrada za Electron `src/main/preload.js`. Každá metoda odpovídá
 * přesně stejnému názvu a pořadí argumentů jako v preloadu, takže `app.js`
 * funguje beze změny. Electron kanál `kebab-case` => Rust příkaz `snake_case`.
 */
(function initTauriBridge() {
  if (window.api) return; // Electron preload již API vystavil

  const tauri = window.__TAURI__;
  const internals = window.__TAURI_INTERNALS__;
  if (!tauri && !internals) {
    // Offline browser preview fallback (never active in Tauri or Electron)
    window.api = new Proxy({
      platform: (navigator.userAgent || '').toLowerCase().includes('win') ? 'win32' : 'linux',
      getConfig: async () => ({ authType: 'none', profiles: [], servers: [], ramMax: 4 }),
      saveConfig: async (cfg) => cfg || {},
      getInstalledVersions: async () => [],
      getSystemInfo: async () => ({ platform: 'linux', gpuName: 'Browser Preview', hasVulkan: true, hasMimalloc: false, totalRamGB: 16, maxAllowedRamGB: 12, recommendedRamGB: 6 }),
      getKeyarts: async () => ({}),
      getActiveSession: async () => ({ running: false }),
      isGameRunning: async () => false,
      pingServer: async () => ({ online: false }),
      pingServersBatch: async () => ({ results: [] }),
      getModrinthProjectDetail: async () => null,
      detectJavas: async () => [],
      checkUpdates: async () => ({ hasUpdate: false }),
      consumePendingPostLaunchEvents: async () => ({ exit: null, crash: null, logs: [], activeTab: null })
    }, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string' && prop.startsWith('on')) return () => () => {};
        return async () => ({ success: false, previewMode: true });
      }
    });
    return;
  }

  function toAssetUrl(filePath) {
    if (!filePath || typeof filePath !== 'string') return '';
    if (/^(https?:|data:|blob:|asset:|tauri:|assets\/)/i.test(filePath)) return filePath;
    const cleanPath = filePath.replace(/^file:\/\/(?:localhost)?(?:\/(?=[A-Za-z]:))?/i, '');
    try {
      if (tauri?.core?.convertFileSrc) {
        return tauri.core.convertFileSrc(cleanPath);
      }
      if (internals?.convertFileSrc) {
        return internals.convertFileSrc(cleanPath);
      }
    } catch (_) { }
    return cleanPath.startsWith('/') ? `file://${cleanPath}` : filePath;
  }

  const invoke = (cmd, args = {}) => {
    if (tauri && tauri.core && typeof tauri.core.invoke === 'function') {
      return tauri.core.invoke(cmd, args);
    }
    if (internals && typeof internals.invoke === 'function') {
      return internals.invoke(cmd, args);
    }
    return Promise.reject(new Error(`Tauri invoke unavailable: ${cmd}`));
  };

  // Fire-and-forget (ekvivalent ipcRenderer.send)
  const send = (cmd, args = {}) => {
    invoke(cmd, args).catch((err) => console.warn(`[TauriBridge] ${cmd} selhal:`, err));
  };

  const on = (eventName, callback) => {
    if (!tauri || !tauri.event || typeof tauri.event.listen !== 'function') return;
    tauri.event.listen(eventName, (event) => {
      try {
        callback(event.payload);
      } catch (err) {
        console.error(`[TauriBridge] Chyba v handleru ${eventName}:`, err);
      }
    });
  };

  // Electron `process.platform` je synchronní hodnota — odvodíme ji z UA WebView
  const ua = navigator.userAgent || '';
  const platform = /Windows/i.test(ua) ? 'win32' : /Mac OS X|Macintosh/i.test(ua) ? 'darwin' : 'linux';

  window.api = {
    platform,
    toAssetUrl,

    // Configuration
    getConfig: () => invoke('get_config'),
    saveConfig: (cfg) => invoke('save_config', { cfg }),

    // Server Status & Ping
    pingServer: (ip, port, force = false) => invoke('ping_server', { ip, port: Number(port) || 25565, force }),
    pingServersBatch: (servers, force = false) => invoke('ping_servers_batch', { servers, force }),

    // Authentication
    loginOffline: (username) => invoke('login_offline', { username }),
    loginMicrosoft: () => invoke('login_microsoft'),
    refreshMicrosoftProfile: () => invoke('refresh_microsoft_profile'),
    onAuthProfileUpdated: (callback) => on('auth-profile-updated', callback),

    // Launch & Process
    launchGame: (profileId, serverIp) => invoke('launch_game', { profileId, serverIp: serverIp ?? null }),
    hotRestartGame: (profileId, targetServerOverride = null, hasPendingDeletes = false) =>
      invoke('hot_restart_game', {
        profileId: profileId ?? null,
        targetServerOverride: targetServerOverride ?? null,
        hasPendingDeletes: Boolean(hasPendingDeletes)
      }),
    getHotRestartCapability: (profileId = null, hasPendingDeletes = false) =>
      invoke('get_hot_restart_capability', {
        profileId: profileId ?? null,
        hasPendingDeletes: Boolean(hasPendingDeletes)
      }),
    killGame: () => invoke('kill_game'),
    cancelLaunch: () => invoke('cancel_launch'),
    isGameRunning: () => invoke('is_game_running'),
    getActiveSession: () => invoke('get_active_session'),
    detectJava: () => invoke('detect_java'),
    getAvailableJavas: () => invoke('get_available_javas'),
    getInstalledVersions: () => invoke('get_installed_versions'),

    // Modrinth Browsing
    searchModrinth: async (query, version, loader, category, projectType, offset, limit) => {
      const res = await invoke('search_modrinth', {
        query: query ?? '',
        version: version ?? null,
        loader: loader ?? null,
        category: category ?? null,
        projectType: projectType ?? null,
        offset: offset ?? 0,
        limit: limit ?? 20
      });
      if (res && typeof res.error === 'string' && res.error) {
        throw new Error(res.error);
      }
      if (res && Array.isArray(res.hits)) {
        const hitsArr = res.hits;
        Object.defineProperty(hitsArr, '_meta', {
          value: {
            rawCount: typeof res.raw_hits_count === 'number' ? res.raw_hits_count : hitsArr.length,
            totalHits: typeof res.total_hits === 'number' ? res.total_hits : hitsArr.length,
            hasMore: typeof res.has_more === 'boolean' ? res.has_more : null
          },
          enumerable: false,
          configurable: true
        });
        return hitsArr;
      }
      return res;
    },
    getModrinthProjectDetail: (idOrSlug) => invoke('get_modrinth_project_detail', { idOrSlug }),
    downloadModOrPack: (options) => invoke('download_mod_or_pack', { options }),
    installModpack: (options) => invoke('install_modrinth_modpack', { options }),
    checkProfileModUpdates: (profileId) => invoke('check_profile_mod_updates', { profileId: profileId ?? null }),
    onModDownloadProgress: (callback) => on('mod-download-progress', callback),
    toggleMod: (modId) => invoke('toggle_mod', { modId }),
    getProfileMods: (profileId) => invoke('get_profile_mods', { profileId: profileId ?? null }),
    toggleProfileMod: (profileId, filename) => invoke('toggle_profile_mod', { profileId, filename }),
    deleteProfileMod: (profileId, filename) => invoke('delete_profile_mod', { profileId, filename }),

    // Profile Import, Upgrade & Management
    discoverInstalledProfiles: (limit) => invoke('discover_installed_profiles', limit != null ? { limit } : {}),
    importProfileDialog: () => invoke('import_profile_dialog'),
    confirmImportProfile: (data) => invoke('confirm_import_profile', { data }),
    importExternalProfilesBatch: (payload) => invoke('import_external_profiles_batch', { data: payload }),
    previewProfileUpgrade: (sourceProfileId, targetVersion, options) =>
      invoke('preview_profile_upgrade', { sourceProfileId, targetVersion, options: options ?? null }),
    upgradeProfile: (sourceProfileId, targetVersion, options) =>
      invoke('upgrade_profile', { sourceProfileId, targetVersion, options: options ?? null }),
    openProfileFolder: (profileId, subfolder) =>
      invoke('open_profile_folder', { profileId: profileId ?? null, subfolder: subfolder ?? null }),
    updateProfileSettings: (profileId, updates) => invoke('update_profile_settings', { profileId, updates }),
    duplicateProfile: (profileId) => invoke('duplicate_profile', { profileId }),
    deleteProfile: (profileId) => invoke('delete_profile', { profileId }),
    resetLauncherData: () => invoke('reset_launcher_data'),
    generateProfileSeed: (profileId) => invoke('generate_profile_seed', { profileId }),
    importProfileSeed: (profileId, seedString) => invoke('import_profile_seed', { profileId, seedString }),
    onProfileSeedProgress: (callback) => on('profile-seed-progress', callback),
    onImportProgress: (callback) => on('import-progress', callback),
    onUpgradeProgress: (callback) => on('upgrade-progress', callback),

    // Profile & Performance Optimization
    applyOnboardingSetup: (mode) => invoke('apply_onboarding_setup', { mode }),
    applyProfileOptimization: (profileId) => invoke('apply_profile_optimization', { profileId }),
    checkOptimizationStatus: (profileId) => invoke('check_optimization_status', { profileId }),
    onOptimizationProgress: (callback) => on('optimization-progress', callback),
    diagnoseProfileHealth: (profileId) => invoke('diagnose_profile_health', { profileId: profileId ?? null }),
    repairProfileHealth: (profileId) => invoke('repair_profile_health', { profileId: profileId ?? null }),
    modBisectStatus: (profileId) => invoke('mod_bisect_status', { profileId: profileId ?? null }),
    modBisectStart: (profileId) => invoke('mod_bisect_start', { profileId: profileId ?? null }),
    modBisectReport: (profileId, crashed) => invoke('mod_bisect_report', { profileId: profileId ?? null, crashed: !!crashed }),
    modBisectCancel: (profileId) => invoke('mod_bisect_cancel', { profileId: profileId ?? null }),

    // Keybinds Management
    getKeybinds: (profileId) => invoke('get_keybinds', { profileId: profileId ?? null }),
    saveKeybinds: (binds, profileId) => invoke('save_keybinds', { binds, profileId: profileId ?? null }),
    resetKeybindsDefault: () => invoke('reset_keybinds_default'),

    // Key Arts & Version Backgrounds
    getKeyarts: async () => {
      const res = await invoke('get_available_keyarts');
      if (res && typeof res === 'object') {
        const mapped = {};
        for (const [k, v] of Object.entries(res)) {
          mapped[k] = typeof v === 'string' ? toAssetUrl(v) : v;
        }
        return mapped;
      }
      return res;
    },
    openKeyartsFolder: () => invoke('open_keyarts_folder'),

    // Event Listeners
    onProgress: (callback) => on('launch-progress', callback),
    onLog: (callback) => on('launch-log', callback),
    onExit: (callback) => on('launch-exit', callback),
    onCrash: (callback) => on('launch-crash', callback),
    onPlaytimeUpdated: (callback) => on('playtime-updated', callback),
    onServersUpdated: (callback) => on('servers-updated', callback),
    onGameStarted: (callback) => on('game-started', callback),
    onGameWindowReady: (callback) => on('game-window-ready', callback),
    onGameStopping: (callback) => on('game-stopping', callback),
    onGameStopped: (callback) => on('game-stopped', callback),
    onOpenModrinthFromGame: (callback) => on('open-modrinth-from-game', callback),
    onShadowHandoffProgress: (callback) => on('shadow-handoff-progress', callback),
    onShadowHandoffComplete: (callback) => on('shadow-handoff-complete', callback),
    onShadowHandoffFailed: (callback) => on('shadow-handoff-failed', callback),
    onWindowHiddenToTray: (callback) => on('window-hidden-to-tray', callback),
    onWindowRestoredFromTray: (callback) => on('window-restored-from-tray', callback),

    // Window controls
    minimizeWindow: () => send('window_minimize'),
    maximizeWindow: () => send('window_maximize'),
    closeWindow: () => send('window_close'),
    isMaximized: () => invoke('window_is_maximized'),
    isTrayAvailable: () => invoke('is_tray_available_cmd'),
    trimMemory: () => send('trim_memory'),
    setActiveTab: (tab) => send('set_active_tab', { tab }),
    consumePendingPostLaunchEvents: () => invoke('consume_pending_post_launch_events'),
    onMaximizeChange: (callback) => on('window-maximize-change', callback),

    // File Dialogs & Shell
    selectSkinFile: () => invoke('select_skin_file'),
    selectCapeFile: () => invoke('select_cape_file'),
    saveOfflineSkin: (skinData) => invoke('save_offline_skin', { skinData }),
    getMojangProfile: () => invoke('get_mojang_profile'),
    uploadMojangSkin: (filePath, variant) => invoke('upload_mojang_skin', { filePath, variant: variant ?? 'classic' }),
    resetMojangSkin: () => invoke('reset_mojang_skin'),
    setMojangCape: (capeId) => invoke('set_mojang_cape', { capeId: capeId ?? null }),
    checkWardenProbe: (profileId) => invoke('check_warden_probe', { profileId: profileId ?? null }),
    disableIllegalMods: (profileId, filename) =>
      invoke('disable_illegal_mods', { profileId: profileId ?? null, filename: filename ?? null }),
    applyCrashFix: (autoFix, profileId) => invoke('apply_crash_fix', { autoFix, profileId: profileId ?? null }),
    scanLauncherCache: () => invoke('scan_launcher_cache'),
    cleanLauncherCache: () => invoke('clean_launcher_cache'),
    cleanAotCache: () => invoke('clean_aot_cache'),
    checkForUpdates: () => invoke('check_for_updates'),
    applyUpdate: (assetUrl) => invoke('apply_update', { assetUrl }),
    getBootFlags: () => invoke('get_boot_flags'),
    restartLauncher: (targetVersion) => invoke('restart_launcher', { targetVersion: targetVersion ?? null }),
    onUpdateProgress: (callback) => on('update-progress', callback),
    checkAudioDlc: () => invoke('check_audio_dlc'),
    downloadAudioDlc: () => invoke('download_audio_dlc'),
    cancelAudioDlc: () => invoke('cancel_audio_dlc'),
    onAudioDlcProgress: (callback) => on('audio-dlc-progress', callback),
    getSystemInfo: () => invoke('get_system_info'),
    openGameDir: () => send('open_game_dir'),
    openUrl: (url) => send('open_url', { url }),
    copyToClipboard: (text) => invoke('copy_to_clipboard', { text }),
    getLatestGameLog: (profileId) => invoke('get_latest_game_log', { profileId: profileId ?? null }),
    openLogInEditor: (profileId) => invoke('open_log_in_editor', { profileId: profileId ?? null }),
    openLogsFolder: (profileId) => invoke('open_logs_folder', { profileId: profileId ?? null }),
    downloadLogMog: (customText, profileId) => invoke('download_log_mog', { customText: customText ?? null, profileId: profileId ?? null }),
    downloadLogMyco: (customText, profileId) => invoke('download_log_myco', { customText: customText ?? null, profileId: profileId ?? null }),
    onAuthStatus: (callback) => on('auth-status', (data) => callback(typeof data === 'string' ? data : (data?.message || JSON.stringify(data)))),

    // Screenshots Gallery
    getProfileScreenshots: async (profileId) => {
      const res = await invoke('get_profile_screenshots', { profileId: profileId ?? null });
      if (res && Array.isArray(res.screenshots)) {
        res.screenshots = res.screenshots.map(sc => ({
          ...sc,
          thumbUrl: toAssetUrl(sc.fullPath || sc.thumbUrl)
        }));
      }
      return res;
    },
    copyScreenshotToClipboard: (fullPath) => invoke('copy_screenshot_to_clipboard', { fullPath }),
    deleteScreenshot: (fullPath) => invoke('delete_screenshot', { fullPath }),
    openFilePath: (fullPath) => invoke('open_file_path', { fullPath }),

    // Resource Packs & Shaders
    getProfilePacks: (profileId, packType) => invoke('get_profile_packs', { profileId: profileId ?? null, packType }),
    toggleProfilePack: (profileId, packType, filename) =>
      invoke('toggle_profile_pack', { profileId: profileId ?? null, packType, filename }),
    deleteProfilePack: (profileId, packType, filename) =>
      invoke('delete_profile_pack', { profileId: profileId ?? null, packType, filename }),

    // Mod Collisions & Drag Skin
    resolveModCollisions: (profileId) => invoke('resolve_mod_collisions', { profileId: profileId ?? null }),
    readSkinPreview: (filePath) => invoke('read_skin_preview', { filePath }),
    onFileDragDrop: (callback) => {
      if (typeof callback !== 'function') return () => { };
      const normalize = (type, payload) => ({
        type,
        paths: Array.isArray(payload?.paths) ? payload.paths.map(String) : [],
        position: payload?.position || null
      });

      const currentWebview = tauri?.webview?.getCurrentWebview?.();
      if (currentWebview && typeof currentWebview.onDragDropEvent === 'function') {
        let disposed = false;
        let unlistenFn = null;
        Promise.resolve(
          currentWebview.onDragDropEvent((event) => {
            if (disposed || !event || !event.payload) return;
            const rawType = String(event.payload.type || '').toLowerCase();
            if (rawType === 'enter' || rawType === 'over' || rawType === 'leave' || rawType === 'drop') {
              callback(normalize(rawType, event.payload));
            }
          })
        )
          .then((fn) => {
            if (disposed) {
              if (typeof fn === 'function') fn();
            } else {
              unlistenFn = fn;
            }
          })
          .catch(() => { });
        return () => {
          disposed = true;
          if (typeof unlistenFn === 'function') unlistenFn();
        };
      }

      if (tauri?.event && typeof tauri.event.listen === 'function') {
        const mappings = [
          ['tauri://drag-enter', 'enter'],
          ['tauri://drag-over', 'over'],
          ['tauri://drag-leave', 'leave'],
          ['tauri://drag-drop', 'drop']
        ];
        const unlisteners = [];
        let disposed = false;
        mappings.forEach(([evtName, type]) => {
          Promise.resolve(
            tauri.event.listen(evtName, (e) => {
              if (disposed) return;
              callback(normalize(type, e?.payload));
            })
          )
            .then((fn) => {
              if (disposed) {
                if (typeof fn === 'function') fn();
              } else {
                unlisteners.push(fn);
              }
            })
            .catch(() => { });
        });
        return () => {
          disposed = true;
          unlisteners.forEach((fn) => {
            if (typeof fn === 'function') fn();
          });
        };
      }

      return () => { };
    },
    saveDraggedSkin: (filePathOrData) => {
      if (filePathOrData && typeof filePathOrData === 'object') {
        return invoke('save_dragged_skin', {
          filePath: filePathOrData.filePath ?? null,
          dataBase64: filePathOrData.dataBase64 ?? null
        });
      }
      return invoke('save_dragged_skin', {
        filePath: typeof filePathOrData === 'string' ? filePathOrData : null,
        dataBase64: null
      });
    },
    preloadLaunchEnvironment: (profileId) => invoke('preload_launch_environment', { profileId: profileId ?? null })
  };

  // Nativní tažení bezrámového okna za titlebar
  window.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.titlebar, .titlebar-drag').forEach((el) => {
      el.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        if (e.target.closest('button, a, input, select, .window-controls')) return;
        if (e.detail === 2) {
          send('window_maximize');
          return;
        }
        if (tauri && tauri.window && typeof tauri.window.getCurrentWindow === 'function') {
          tauri.window.getCurrentWindow().startDragging().catch(() => { });
        }
      });
    });
  });
})();
