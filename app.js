// --- app.js (VERSIÓN RESTAURADA Y CORREGIDA) ---

const app = {
    initialize: async () => {
        await api.loadInitialFlights();
        app.loadSettings();
        app.updateDataLists();
        const licencias = userProfile.licenses?.dgac?.licencias || [];
        const esUsuarioNuevo = licencias.length === 0 && flightData.length === 0;

        if (esUsuarioNuevo && !onboarding.isDone()) {
            onboarding.show();
        }
        if (licencias.length === 0 && flightData.length === 0) {
            ui.showView('view-settings');
            setTimeout(() => {
                const licPanel = document.querySelector('[data-panel="panel-licencias"]');
                if (licPanel) licPanel.click();
                ui.showNotification('👋 Bienvenido. Agrega tu primera licencia para comenzar.', 'info');
            }, 300);
        } else {
            ui.showView('view-dashboard');
        }
        plan.apply();
        await backupManager.initialize();
        app.updateSortButtonText();
        app.updateOfflineBar();
        app.setupOfflineListeners();
        // Sincronizar pendientes si hay señal al abrir (ej: se guardaron offline y se reabrió con conexión)
        if (navigator.onLine && api._getPendingQueue().length > 0) {
            await api.syncPendingFlights();
            // Recargar desde la nube: la carga inicial se hizo antes de sincronizar,
            // por lo que los vuelos recién subidos no estaban en flightData.
            await api.loadInitialFlights();
            render.dashboard();
            app.updateOfflineBar();
        }
        anotaciones.injectStyles();
        await anotaciones.load();
        setTimeout(async () => {
            const urlParams = new URLSearchParams(window.location.search);
            const checkout = urlParams.get('checkout');
            if (checkout === 'success') {
                const updatedProfile = await api.loadProfile();
                if (updatedProfile) userProfile = { ...userProfile, ...updatedProfile };
                plan.apply();
                app.loadSettings();
                ui.showCheckoutResult('success');
                window.history.replaceState({}, '', window.location.pathname);
            } else if (checkout === 'cancelled') {
                ui.showCheckoutResult('cancelled');
                window.history.replaceState({}, '', window.location.pathname);
            }
            const subscription = urlParams.get('subscription');
            if (subscription === 'success') {
                // Primer cobro ya confirmado (síncrono en subscription/create) — Pro otorgado.
                const updatedProfile = await api.loadProfile();
                if (updatedProfile) userProfile = { ...userProfile, ...updatedProfile };
                plan.apply();
                app.loadSettings();
                ui.showCheckoutResult('success', {
                    planLabel: 'Pro',
                    autopay: true,
                    expiresAt: userProfile.planExpiresAt
                        ? new Date(userProfile.planExpiresAt).toLocaleDateString('es-CL', { day: 'numeric', month: 'long', year: 'numeric' })
                        : null,
                });
                window.history.replaceState({}, '', window.location.pathname);
            } else if (subscription === 'pending') {
                // Tarjeta registrada; el primer cobro llega async por webhook.
                // No se otorga Pro acá — evita mostrar éxito antes de confirmar el cobro real.
                const updatedProfile = await api.loadProfile();
                if (updatedProfile) userProfile = { ...userProfile, ...updatedProfile };
                plan.apply();
                app.loadSettings();
                ui.showNotification('Tarjeta registrada. Confirmando tu primer cobro…', 'info');
                window.history.replaceState({}, '', window.location.pathname);
            } else if (subscription === 'failed') {
                ui.showNotification('No se pudo registrar la tarjeta. Intenta nuevamente.', 'error');
                window.history.replaceState({}, '', window.location.pathname);
            }
            if (urlParams.get('couponInvalid') === '1') {
                ui.showNotification('El código de descuento no era válido — se activó sin descuento.', 'error');
            }
            // Redirigido desde una herramienta Pro (CX-3 / EasyPlan) sin plan
            // Links de correo (?upgrade=cafe|annual) suelen abrirse en un navegador
            // sin la app instalada: la primera visita instala el service worker y su
            // controllerchange recarga la página DESPUÉS de que limpiamos la URL, y
            // el modal se perdía. Guardamos la intención en sessionStorage (máx. 2 min)
            // hasta que el usuario cierre el modal o elija un plan.
            let upgrade = urlParams.get('upgrade');
            if (upgrade) {
                sessionStorage.setItem('_pendingUpgrade', JSON.stringify({ v: upgrade, t: Date.now() }));
            } else {
                try {
                    const pend = JSON.parse(sessionStorage.getItem('_pendingUpgrade') || 'null');
                    if (pend && Date.now() - pend.t < 120000) upgrade = pend.v;
                    else sessionStorage.removeItem('_pendingUpgrade');
                } catch { sessionStorage.removeItem('_pendingUpgrade'); }
            }
            if (upgrade === 'envuelo' || upgrade === 'annual' || upgrade === 'cafe') {
                plan.showUpgradeScreen();
                // Link del correo post-café: abrir con el plan anual ya seleccionado
                if (upgrade === 'annual') {
                    const toggle = document.getElementById('upgrade-billing-toggle');
                    if (toggle) { toggle.checked = true; plan._onBillingToggle(true); }
                }
                // Link del anuncio del café: llevar la vista al botón y destacarlo
                if (upgrade === 'cafe') {
                    const btn = document.querySelector('.upgrade-cafe-btn');
                    if (btn) {
                        btn.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        btn.classList.add('highlight');
                    }
                }
                window.history.replaceState({}, '', window.location.pathname);
            }
        }, 500);
        app.setupEventListeners();
        app.setupLogbookActionsListener();

        // Módulo En Vuelo: restaura vuelo activo (badge + barra) y flota
        liveLog.init();
        pesoBalance.init();
        document.getElementById('flight-timer-bar')?.addEventListener('click', () => ui.showView('view-live-log'));

        if ('serviceWorker' in navigator) {
            navigator.serviceWorker.register('./sw.js')
                .then((reg) => console.log('Service Worker Registrado. Scope:', reg.scope))
                .catch(error => console.error('Error al registrar Service Worker:', error));

            // Cuando un SW nuevo toma control, el HTML ya cargado puede quedar
            // desincronizado con el JS recién actualizado (ej: nav con un botón
            // que el JS viejo no reconoce). Recargar una vez garantiza que HTML
            // y JS siempre correspondan a la misma versión tras cada deploy.
            let swRefreshing = false;
            navigator.serviceWorker.addEventListener('controllerchange', () => {
                if (swRefreshing) return;
                swRefreshing = true;
                window.location.reload();
            });
        }
    },

    setupLogbookActionsListener: () => {
        const container = document.getElementById('view-logbook');
        if (!container) return; 
        if (container.dataset.listenerAttached) return;
        container.dataset.listenerAttached = 'true';

        container.addEventListener('click', async (e) => {
            const editButton = e.target.closest('.edit-flight-btn');
            if (editButton) {
                const flightId = editButton.dataset.flightId;
                const flightToEdit = flightData.find(f => f && f.id == flightId);
                if (flightToEdit) {
                    logbookState.editingFlightId = flightId;
                    addFlightModal.open(flightId);
                    ui.populateFlightForm(flightToEdit);
                    ui.setFlightFormMode('edit');
                }
                return;
            }

            const deleteButton = e.target.closest('.delete-flight-btn');
            if (deleteButton) {
                const flightId = deleteButton.dataset.flightId;
                const flightToDelete = flightData.find(f => f && f.id == flightId);
                if (flightToDelete) {
                    const flightInfo = `${new Date(flightToDelete.Fecha).toLocaleDateString()} | ${flightToDelete['Aeronave Marca y Modelo']} | ${flightToDelete.Desde}-${flightToDelete.Hasta}`;
                    if (confirm(`¿Estás seguro de que quieres borrar este vuelo?\n\n${flightInfo}`)) {
                        const success = await api.deleteFlight(flightId);
                        if (success) {
                            ui.showNotification("Vuelo borrado con éxito.", "success");
                            render.detailedLog();
                        } else {
                            alert("No se pudo encontrar el vuelo para borrar.");
                        }
                    }
                }
                return;
            }

            const detailsButton = e.target.closest('.toggle-details-btn');
            if (detailsButton) {
                const card = detailsButton.closest('.flight-card');
                const details = card.querySelector('.flight-card-details');
                if (details) {
                    const isHidden = details.style.display === 'none' || !details.style.display;
                    details.style.display = isHidden ? 'block' : 'none';
                    detailsButton.textContent = isHidden ? 'Ocultar Detalles' : 'Ver Detalles';
                }
            }
        });
    },

    setupEventListeners: () => {
        if (document.body.dataset.listenersAttached) return;
        document.body.dataset.listenersAttached = 'true';

        // --- NAVEGACIÓN Y DROPDOWNS ---
        const navDropdownToggle = document.getElementById('summaries-dropdown-toggle');
        const navDropdownMenu = document.getElementById('summaries-dropdown-menu');
        // Inicializar validación de campos de tiempo
        ui.setupRealTimeValidation();
        ui.setupBoltButtons();
        const sortDropdownToggle = document.getElementById('sort-order-toggle');
        const sortDropdownMenu = document.getElementById('sort-order-menu');
        const bitacoraDropdownToggle = document.getElementById('bitacora-dropdown-toggle');
        const bitacoraDropdownMenu = document.getElementById('bitacora-dropdown-menu');
        const envueloDropdownToggle = document.getElementById('envuelo-dropdown-toggle');
        const envueloDropdownMenu = document.getElementById('envuelo-dropdown-menu');
        const hamburgerBtn = document.getElementById('hamburger-btn');
        const mainNav = document.getElementById('main-nav');

        const colVisibilityPanel = document.getElementById('col-visibility-panel');
        const closeAllDropdowns = () => {
            navDropdownMenu?.classList.remove('active');
            bitacoraDropdownMenu?.classList.remove('active');
            envueloDropdownMenu?.classList.remove('active');
            sortDropdownMenu?.classList.remove('active');
            if (colVisibilityPanel) colVisibilityPanel.style.display = 'none';
        };

        document.getElementById('col-visibility-toggle')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = colVisibilityPanel.style.display === 'block';
            closeAllDropdowns();
            colVisibilityPanel.style.display = isOpen ? 'none' : 'block';
        });
        document.addEventListener('click', (e) => {
            if (colVisibilityPanel && colVisibilityPanel.style.display === 'block' && !colVisibilityPanel.contains(e.target) && e.target.id !== 'col-visibility-toggle') {
                colVisibilityPanel.style.display = 'none';
            }
        });

        const closeMobileNav = () => {
            hamburgerBtn?.classList.remove('open');
            mainNav?.classList.remove('mobile-nav-open');
            navDropdownMenu?.classList.remove('mobile-submenu-open');
            bitacoraDropdownMenu?.classList.remove('mobile-submenu-open');
            envueloDropdownMenu?.classList.remove('mobile-submenu-open');
        };

        // Dropdown Resúmenes (solo desktop)
        if (navDropdownToggle) {
            navDropdownToggle.addEventListener('click', (e) => {
                if (window.innerWidth <= 800) return;
                e.preventDefault();
                const isOpen = navDropdownMenu.classList.contains('active');
                closeAllDropdowns();
                if (!isOpen) navDropdownMenu.classList.add('active');
            });
        }

        // Dropdown Bitácora (solo desktop)
        if (bitacoraDropdownToggle) {
            bitacoraDropdownToggle.addEventListener('click', (e) => {
                if (window.innerWidth <= 800) return;
                e.preventDefault();
                const isOpen = bitacoraDropdownMenu.classList.contains('active');
                closeAllDropdowns();
                if (!isOpen) bitacoraDropdownMenu.classList.add('active');
            });
        }

        // Dropdown En Vuelo (solo desktop)
        if (envueloDropdownToggle) {
            envueloDropdownToggle.addEventListener('click', (e) => {
                if (window.innerWidth <= 800) return;
                e.preventDefault();
                const isOpen = envueloDropdownMenu.classList.contains('active');
                closeAllDropdowns();
                if (!isOpen) envueloDropdownMenu.classList.add('active');
            });
        }

        // Dropdown Ordenar
        if (sortDropdownToggle && sortDropdownMenu) {
            sortDropdownToggle.addEventListener('click', (e) => {
                e.stopPropagation();
                const isOpen = sortDropdownMenu.classList.contains('active');
                closeAllDropdowns();
                if (!isOpen) sortDropdownMenu.classList.add('active');
            });
            sortDropdownMenu.addEventListener('click', (e) => {
                e.preventDefault();
                const target = e.target.closest('.sort-option');
                if (target) {
                    logbookState.sortOrder = target.dataset.sort;
                    app.updateSortButtonText();
                    render.detailedLog();
                    sortDropdownMenu.classList.remove('active');
                }
            });
        }

        // Clicks en links con data-view (desktop y mobile comparten este handler)
        document.querySelector('header').addEventListener('click', (e) => {
            const link = e.target.closest('a.nav-link[data-view]');
            if (!link) return;
            e.preventDefault();
            const licenciasGuardadas = licenseSystem.getData()?.licencias || [];
            const licenciasProfile = userProfile.licenses?.dgac?.licencias || [];
            const sinLicencias = licenciasGuardadas.length === 0 && licenciasProfile.length === 0;
            if (sinLicencias && flightData.length === 0 && link.dataset.view !== 'view-settings') {
                ui.showNotification('Agrega al menos una licencia antes de continuar.', 'error');
                return;
            }
            if (logbookState.editingFlightId) ui.resetFlightForm();
            closeAllDropdowns();
            closeMobileNav();
            ui.showView(link.dataset.view);
        });

        // --- MENÚ MÓVIL ---
        if (hamburgerBtn && mainNav) {
            hamburgerBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                hamburgerBtn.classList.toggle('open');
                mainNav.classList.toggle('mobile-nav-open');
            });

            mainNav.addEventListener('click', (e) => {
                const link = e.target.closest('.nav-link');
                if (!link) return;

                const isMobile = window.innerWidth <= 800;

                if (link.id === 'bitacora-dropdown-toggle') {
                    e.preventDefault();
                    if (isMobile) {
                        bitacoraDropdownMenu.classList.toggle('mobile-submenu-open');
                        navDropdownMenu?.classList.remove('mobile-submenu-open');
                    }
                } else if (link.id === 'summaries-dropdown-toggle') {
                    e.preventDefault();
                    if (isMobile) {
                        navDropdownMenu.classList.toggle('mobile-submenu-open');
                        bitacoraDropdownMenu?.classList.remove('mobile-submenu-open');
                        envueloDropdownMenu?.classList.remove('mobile-submenu-open');
                    }
                } else if (link.id === 'envuelo-dropdown-toggle') {
                    e.preventDefault();
                    if (isMobile) {
                        envueloDropdownMenu.classList.toggle('mobile-submenu-open');
                        navDropdownMenu?.classList.remove('mobile-submenu-open');
                        bitacoraDropdownMenu?.classList.remove('mobile-submenu-open');
                    }
                } else {
                    if (isMobile) {
                        hamburgerBtn.classList.remove('open');
                        mainNav.classList.remove('mobile-nav-open');
                        bitacoraDropdownMenu?.classList.remove('mobile-submenu-open');
                        navDropdownMenu?.classList.remove('mobile-submenu-open');
                        envueloDropdownMenu?.classList.remove('mobile-submenu-open');
                    }
                }
            });
        }

        // --- FORMULARIO DE VUELO ---
        document.getElementById('flight-form').addEventListener('submit', app.handleFlightSubmit);

        // Clonar ANTES de añadir listeners, para limpiar cualquier listener previo
        document.querySelectorAll('#flight-form .next-btn').forEach(btn => {
            btn.replaceWith(btn.cloneNode(true));
        });
        document.querySelectorAll('#flight-form .prev-btn').forEach(btn => {
            btn.replaceWith(btn.cloneNode(true));
        });

        // Ahora añadir listeners sobre los nodos frescos
        document.querySelectorAll('#flight-form .next-btn').forEach(btn => {
            if (btn.id === 'review-flight-btn') {
                btn.addEventListener('click', app.handleFlightReview);
            } else {
                btn.addEventListener('click', () => ui.goToStep(ui.getCurrentStep() + 1));
            }
        });
        document.querySelectorAll('#flight-form .prev-btn').forEach(btn => {
            btn.addEventListener('click', () => ui.goToStep(ui.getCurrentStep() - 1));
        });
        document.getElementById('condicionIFR').addEventListener('input', (e) => {
            const val = parseFloat(e.target.value) || 0;
            document.getElementById('ifr-approaches-container').classList.toggle('hidden', val <= 0);
        });

        // --- MODALES ---
        const filterModal = document.getElementById('filter-modal');
        const restoreModal = document.getElementById('restore-modal');
        const printModal = document.getElementById('print-modal');

        document.getElementById('open-filter-modal-btn').addEventListener('click', app.openFilterModal);
        filterModal.querySelector('.close-button').addEventListener('click', app.closeFilterModal);
        printModal.querySelector('.close-button').addEventListener('click', () => printModal.classList.remove('open'));
        restoreModal.querySelector('.close-button').addEventListener('click', () => backupManager.closeRestoreModal());

        document.getElementById('advanced-filter-form').addEventListener('submit', (e) => {
            e.preventDefault();
            logbookState.filters = {};
            document.getElementById('advanced-filter-form').querySelectorAll('input[data-filter-key]').forEach(input => {
                if (input.value) logbookState.filters[input.dataset.filterKey] = input.value;
            });
            const hidden = new Set();
            document.querySelectorAll('[data-hide-col]').forEach(cb => {
                if (!cb.checked) hidden.add(cb.dataset.hideCol);
            });
            logbookState.hiddenColumns = hidden;
            userProfile.hiddenColumns = [...hidden];
            logbookState.currentPage = 1;
            render.detailedLog();
            app.closeFilterModal();
        });

        document.getElementById('reset-filter-btn').addEventListener('click', () => {
            logbookState.filters = {};
            logbookState.hiddenColumns = new Set();
            userProfile.hiddenColumns = [];
            document.getElementById('advanced-filter-form').reset();
            logbookState.currentPage = 1;
            render.detailedLog();
            app.closeFilterModal();
        });

        document.getElementById('open-print-modal-btn').addEventListener('click', () => {
            const lastPageNumber = ui.getLastPageNumber();
            document.getElementById('print-page-to').placeholder = `Última (${lastPageNumber})`;
            if (!document.getElementById('print-page-from').value) document.getElementById('print-page-from').value = 1;
            printModal.classList.add('open');
        });

        document.getElementById('print-report-form').addEventListener('submit', (e) => {
            e.preventDefault();
            reportGenerator.generate();
            printModal.classList.remove('open');
        });

        // --- PAGINACIÓN Y LOGBOOK ---
        const paginationControls = document.getElementById('pagination-controls');
        if (paginationControls) {
            paginationControls.addEventListener('click', (e) => {
                if (e.target.closest('[data-page-nav="prev"]') && !e.target.closest('[data-page-nav="prev"]').disabled) {
                    logbookState.currentPage--; render.detailedLog();
                }
                if (e.target.closest('[data-page-nav="next"]') && !e.target.closest('[data-page-nav="next"]').disabled) {
                    logbookState.currentPage++; render.detailedLog();
                }
            });
            const itemsPerPageSelect = document.getElementById('items-per-page-desktop');
            if (itemsPerPageSelect) {
                itemsPerPageSelect.addEventListener('change', (e) => {
                    logbookState.itemsPerPage = parseInt(e.target.value, 10);
                    logbookState.currentPage = 1;
                    render.detailedLog();
                });
            }
        }

        document.getElementById('clear-logbook-filter-btn').addEventListener('click', () => {
            logbookState.filters = {};
            document.getElementById('advanced-filter-form').reset();
            logbookState.currentPage = 1;
            render.detailedLog();
        });

        // --- RESÚMENES ---
        document.getElementById('time-summary-year-select').addEventListener('change', summaryRenderer.byTime);
        document.getElementById('type-summary-year-select').addEventListener('change', summaryRenderer.byType);
        document.getElementById('type-summary-month-select').addEventListener('change', summaryRenderer.byType);
        document.getElementById('airport-summary-year-select').addEventListener('change', summaryRenderer.byAirport);
        document.getElementById('airport-summary-month-select').addEventListener('change', summaryRenderer.byAirport);
        document.getElementById('aircraft-summary-year-select').addEventListener('change', summaryRenderer.byAircraft);
        document.getElementById('aircraft-summary-month-select').addEventListener('change', summaryRenderer.byAircraft);

        document.getElementById('aircraft-group-by-buttons').addEventListener('click', (e) => {
            const target = e.target.closest('.toggle-btn');
            if (target && !target.classList.contains('active')) {
                document.querySelectorAll('#aircraft-group-by-buttons .toggle-btn').forEach(btn => btn.classList.remove('active'));
                target.classList.add('active');
                summaryRenderer.byAircraft();
            }
        });

        document.getElementById('page-summary-filter-btn').addEventListener('click', summaryRenderer.byPage);
        document.getElementById('page-summary-reset-btn').addEventListener('click', () => {
            document.getElementById('page-summary-from').value = '';
            document.getElementById('page-summary-to').value = '';
            summaryRenderer.byPage();
        });

        // Resumen IFR
        const ifrFilterMode = document.getElementById('ifr-filter-mode');
        if (ifrFilterMode) {
            ifrFilterMode.addEventListener('change', (e) => {
                const isRecency = e.target.value === 'recency';
                document.getElementById('ifr-recency-group').style.display = isRecency ? 'flex' : 'none';
                document.getElementById('ifr-calendar-group').style.display = isRecency ? 'none' : 'flex';
                summaryRenderer.byIFR();
            });
        }
        document.getElementById('ifr-period-select')?.addEventListener('change', summaryRenderer.byIFR);
        document.getElementById('ifr-summary-year-select')?.addEventListener('change', summaryRenderer.byIFR);
        document.getElementById('ifr-summary-month-select')?.addEventListener('change', summaryRenderer.byIFR);
        document.getElementById('ifr-group-by-buttons')?.addEventListener('click', (e) => {
            const target = e.target.closest('.toggle-btn');
            if (target && !target.classList.contains('active')) {
                document.querySelectorAll('#ifr-group-by-buttons .toggle-btn').forEach(btn => btn.classList.remove('active'));
                target.classList.add('active');
                summaryRenderer.byIFR();
            }
        });

        // --- FORMATO DE HORAS ---
        document.querySelectorAll('input[name="hoursFormat"]').forEach(radio => {
            radio.addEventListener('change', (e) => {
                userProfile.hoursFormat = e.target.value;
                api.saveProfile(userProfile);
                const activeView = document.querySelector('.view.active');
                const renderFn = activeView ? ui.renderMap[activeView.id] : null;
                if (renderFn) renderFn();
            });
        });

        // Soporte para selector dropdown si se usa en lugar de radios
        const hoursSelector = document.getElementById('hoursFormatSelector');
        if (hoursSelector) {
            hoursSelector.addEventListener('change', (e) => {
                userProfile.hoursFormat = e.target.value;
                api.saveProfile(userProfile);
                const activeView = document.querySelector('.view.active');
                const renderFn = activeView ? ui.renderMap[activeView.id] : null;
                if (renderFn) renderFn();
            });
        }

        // --- CONFIGURACIÓN ---
        document.getElementById('save-settings-btn').addEventListener('click', app.saveSettings);

        // Detectar cambios en cualquier input/select del panel de configuración
        const settingsView = document.getElementById('view-settings');
        if (settingsView) {
            settingsView.addEventListener('change', () => app._setSettingsDirty(true));
            settingsView.addEventListener('input',  () => app._setSettingsDirty(true));
        }
        // --- FORMATO DE BITÁCORA (vuelos por página) ---
        document.getElementById('pagina-config-add-btn')?.addEventListener('click', () => app.addPaginaConfigRow());
        document.getElementById('pagina-config-rows')?.addEventListener('click', (e) => {
            const btn = e.target.closest('.pcr-remove');
            if (btn) app.removePaginaConfigRow(parseInt(btn.dataset.index));
        });
        document.getElementById('pagina-config-rows')?.addEventListener('input', (e) => {
            if (e.target.matches('.pcr-desde')) app._updatePaginaHastaLabels();
        });

        document.getElementById('download-excel-btn')?.addEventListener('click', () => api.exportToExcel());
        document.getElementById('download-csv-btn')?.addEventListener('click', () => api.exportToCSV());
        document.getElementById('clear-local-data-btn')?.addEventListener('click', () => backupManager.clearLocalCache());
        document.getElementById('open-saldo-inicial-btn')?.addEventListener('click', () => saldoInicial.open());

        document.querySelectorAll('.settings-nav-item, .settings-tab-item').forEach(btn => {
            btn.addEventListener('click', () => {
                const panelId = btn.dataset.panel;
                document.querySelectorAll('.settings-panel').forEach(p => p.classList.remove('active'));
                document.querySelectorAll('.settings-nav-item, .settings-tab-item').forEach(b => b.classList.remove('active'));
                document.querySelectorAll(`[data-panel="${panelId}"]`).forEach(b => b.classList.add('active'));
                document.getElementById(panelId)?.classList.add('active');
                if (panelId === 'panel-cuenta') miCuenta.init();
            });
        });
        document.getElementById('download-template-btn')?.addEventListener('click', () => api.downloadTemplate());
        document.getElementById('upload-excel-btn')?.addEventListener('click', () => {
        document.getElementById('excel-file-input').click();
        });

        document.getElementById('delete-all-flights-btn')?.addEventListener('click', async () => {
            const modal = document.createElement('div');
            modal.className = 'modal open';
            modal.style.zIndex = "10001";
            modal.innerHTML = `
            <div class="modal-content" style="max-width:440px;">
                <div class="modal-header"><h3>¿Eliminar todos los vuelos?</h3></div>
                <p style="color:#aaa;margin:0 0 0.75rem;">Esta acción moverá <strong style="color:#fff;">todos tus vuelos</strong> a la papelera. Podrás restaurarlos durante <strong style="color:#fff;">30 días</strong>; después se eliminarán definitivamente.</p>
                <p style="color:#888;font-size:13px;margin:0 0 1rem;">Antes de eliminar se descargará automáticamente un respaldo CSV de tu bitácora.</p>
                <p style="color:#aaa;font-size:13px;margin:0 0 0.5rem;">Para confirmar, escribe <strong style="color:#e57373;">ELIMINAR</strong>:</p>
                <input type="text" id="del-all-input" autocomplete="off" autocapitalize="characters" style="width:100%;padding:10px 12px;background:#111;border:1px solid #333;border-radius:6px;color:#fff;font-size:14px;box-sizing:border-box;margin-bottom:1rem;">
                <div style="display:flex;gap:12px;justify-content:flex-end;padding-top:1rem;border-top:1px solid #333;">
                    <button id="del-all-cancel" class="btn-secondary">Cancelar</button>
                    <button id="del-all-confirm" class="btn-danger" disabled>Eliminar todo</button>
                </div>
            </div>`;
            document.body.appendChild(modal);
            const input = modal.querySelector('#del-all-input');
            const confirmBtn = modal.querySelector('#del-all-confirm');
            input.addEventListener('input', () => {
                confirmBtn.disabled = input.value.trim().toUpperCase() !== 'ELIMINAR';
            });
            modal.querySelector('#del-all-cancel').addEventListener('click', () => modal.remove());
            confirmBtn.addEventListener('click', async () => {
                if (confirmBtn.disabled) return;
                modal.remove();
                const ok = await api.deleteAllFlights();
                if (ok) {
                    ui.showNotification("Vuelos movidos a la papelera. Puedes restaurarlos durante 30 días.", "success");
                    render.dashboard();
                }
            });
        });

        document.getElementById('open-trash-btn')?.addEventListener('click', () => app.showTrashModal());

        document.getElementById('excel-file-input')?.addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;
            const result = await dataImporter.processExcelFile(file);
            if (result.success) {
                // Step 1: confirm date format and re-parse all dates
                const dateFmt = await dataImporter.showDateValidationModal(result.data, result.rawDates);
                if (dateFmt === null) { e.target.value = ''; return; }
                dataImporter.reparseFlightDates(result.data, result.rawDates, dateFmt);

                // Step 2: verify totals
                const confirmed = await dataImporter.showValidationModal(result.data);
                if (confirmed) {
                    // Step 3: page numbering
                    const currentMaxPage = flightData.reduce((max, f) => {
                        const p = parseInt(f['Pagina Bitacora a Replicar']) || 0;
                        return p > max ? p : max;
                    }, 0);

                    // Detectar si algún vuelo importado es anterior al más antiguo existente
                    const existingDated = flightData.filter(f =>
                        !f.es_saldo_inicial && f.Fecha instanceof Date && !isNaN(f.Fecha.getTime())
                    );
                    const oldestExistingDate = existingDated.reduce(
                        (min, f) => (!min || f.Fecha < min) ? f.Fecha : min, null
                    );
                    const hasOlderFlights = oldestExistingDate !== null && result.data.some(f => {
                        const d = f.Fecha instanceof Date ? f.Fecha : new Date(f['Fecha']);
                        return !isNaN(d) && d < oldestExistingDate;
                    });
                    const existingCount = existingDated.length;

                    const pageMode = await dataImporter.showPageNumberModal(result.data, currentMaxPage, hasOlderFlights, existingCount);
                    if (pageMode === null) { e.target.value = ''; return; }
                    if (pageMode === 'auto') {
                        // result.data is reversed from Excel order; restore original row rank
                        const n = result.data.length;
                        const assignedPages = assignPageNumbers(currentMaxPage + 1, 0, n, userProfile?.paginaConfig);
                        result.data.forEach((f, i) => {
                            const excelRank = n - 1 - i; // 0 = primera fila del Excel
                            f['Pagina Bitacora a Replicar'] = assignedPages[excelRank];
                        });
                    } else if (pageMode === 'insert_start') {
                        // Asignar páginas 1..N a los importados en orden cronológico
                        const sorted = [...result.data].sort((a, b) => {
                            const aTime = a.Fecha instanceof Date ? a.Fecha.getTime() : 0;
                            const bTime = b.Fecha instanceof Date ? b.Fecha.getTime() : 0;
                            return aTime - bTime;
                        });
                        const assignedPages = assignPageNumbers(1, 0, sorted.length, userProfile?.paginaConfig);
                        sorted.forEach((f, i) => {
                            f['Pagina Bitacora a Replicar'] = assignedPages[i];
                        });
                        const importedMaxPage = assignedPages[assignedPages.length - 1] || 1;

                        // Correr las páginas de los vuelos ya guardados
                        const dataStatus = document.getElementById('data-status');
                        dataStatus.textContent = 'Renumerando páginas existentes...';
                        dataStatus.className = 'status info';
                        const renumbered = await api.renumberExistingFlights(importedMaxPage);
                        if (!renumbered) {
                            ui.showNotification('Error al renumerar los vuelos existentes. Importación cancelada.', 'error');
                            dataStatus.textContent = 'Error al renumerar páginas.';
                            dataStatus.className = 'status error';
                            e.target.value = '';
                            return;
                        }
                    }
                    const dataStatus = document.getElementById('data-status');
                    dataStatus.textContent = 'Iniciando importación...';
                    dataStatus.className = 'status info';

                    const importBar = document.getElementById('import-bar');
                    const importBarText = document.getElementById('import-bar-text');
                    const progressBar = document.getElementById('import-progress-bar');

                    if (importBar) importBar.classList.remove('hidden');

                    const warnUnload = (event) => { event.preventDefault(); event.returnValue = ''; };
                    window.addEventListener('beforeunload', warnUnload);

                    try {
                        const total = result.data.length;
                        const chunkSize = 50;
                        let processed = 0;

                        for (let i = 0; i < total; i += chunkSize) {
                            const chunk = result.data.slice(i, i + chunkSize);
                            const success = await api.saveFlightsBatch(chunk);

                            if (!success) throw new Error("Error al guardar lote de vuelos.");

                            processed += chunk.length;
                            const progressMsg = `Importando: ${processed} de ${total} vuelos (${Math.round((processed/total)*100)}%)`;
                            dataStatus.textContent = progressMsg;
                            if (importBarText) importBarText.textContent = progressMsg;
                            if (progressBar) progressBar.value = Math.round((processed / total) * 100);
                        }

                        const successMsg = `✓ ${total} vuelos importados con éxito.`;
                        ui.showNotification(successMsg, 'success');
                        dataStatus.textContent = successMsg;
                        dataStatus.className = 'status success';

                        if (importBar) {
                            importBar.classList.add('success');
                            if (importBarText) importBarText.textContent = successMsg;
                        }

                        await api.loadInitialFlights();
                        render.dashboard();
                    } catch (error) {
                        console.error(error);
                        ui.showNotification("Error durante la importación: " + error.message, 'error');
                        dataStatus.textContent = 'Error en la importación.';
                        dataStatus.className = 'status error';
                    } finally {
                        window.removeEventListener('beforeunload', warnUnload);
                        setTimeout(() => {
                            if (importBar) importBar.classList.add('hidden');
                        }, 4000);
                    }
                } else {
                    const dataStatus = document.getElementById('data-status');
                    dataStatus.textContent = 'Importación cancelada.';
                    dataStatus.className = 'status';
                }
            }
            e.target.value = '';
        });

        // --- CIERRE GLOBAL AL HACER CLICK FUERA ---
        if (!window.globalClickListenerAttached) {
            let mousedownTarget = null;
            window.addEventListener('mousedown', (e) => { mousedownTarget = e.target; });
            window.addEventListener('click', (e) => {
                if (e.target === mousedownTarget) {
                    if (filterModal && e.target === filterModal) app.closeFilterModal();
                    if (restoreModal && e.target === restoreModal) backupManager.closeRestoreModal();
                    if (printModal && e.target === printModal) printModal.classList.remove('open');
                }
                // Cerrar dropdowns al hacer click fuera
                if (navDropdownMenu && navDropdownToggle && !navDropdownToggle.contains(e.target) && !navDropdownMenu.contains(e.target)) {
                    navDropdownMenu.classList.remove('active');
                }
                if (bitacoraDropdownMenu && bitacoraDropdownToggle && !bitacoraDropdownToggle.contains(e.target) && !bitacoraDropdownMenu.contains(e.target)) {
                    bitacoraDropdownMenu.classList.remove('active');
                }
                if (envueloDropdownMenu && envueloDropdownToggle && !envueloDropdownToggle.contains(e.target) && !envueloDropdownMenu.contains(e.target)) {
                    envueloDropdownMenu.classList.remove('active');
                }
                if (sortDropdownMenu && sortDropdownToggle && !sortDropdownToggle.contains(e.target) && !sortDropdownMenu.contains(e.target)) {
                    sortDropdownMenu.classList.remove('active');
                }
            });
            window.globalClickListenerAttached = true;
        }
    },

    updateOfflineBar: () => {
        const bar     = document.getElementById('offline-bar');
        const label   = document.getElementById('offline-pending-label');
        if (!bar) return;
        const pending = api._getPendingQueue().length;
        const offline = !navigator.onLine;
        if (offline || pending > 0) {
            bar.style.display = 'flex';
            if (pending > 0) {
                label.textContent = `— ${pending} vuelo(s) pendiente(s) de sincronizar`;
            } else {
                label.textContent = '— Los vuelos se guardarán localmente hasta recuperar señal.';
            }
        } else {
            bar.style.display = 'none';
        }
    },

    setupOfflineListeners: () => {
        window.addEventListener('offline', () => {
            app.updateOfflineBar();
        });
        window.addEventListener('online', async () => {
            const pending = api._getPendingQueue().length;
            if (pending > 0) {
                await api.syncPendingFlights();
                await api.loadInitialFlights();
                render.dashboard();
                render.detailedLog();
            }
            app.updateOfflineBar();
        });
    },

    openFilterModal: () => { document.getElementById('filter-modal').classList.add('open'); },
    closeFilterModal: () => { document.getElementById('filter-modal').classList.remove('open'); },

    // ── Papelera de vuelos (soft-delete, retención 30 días) ──────
    showTrashModal: async () => {
        const modal = document.createElement('div');
        modal.className = 'modal open';
        modal.style.zIndex = "10001";
        modal.innerHTML = `
        <div class="modal-content" style="max-width:580px;">
            <div class="modal-header">
                <h3>🗑 Papelera de vuelos</h3>
                <span class="close-button" style="cursor:pointer;">×</span>
            </div>
            <p style="color:#888;font-size:13px;margin:0 0 1rem;">Los vuelos eliminados se conservan aquí durante <strong style="color:#aaa;">30 días</strong> antes de borrarse definitivamente.</p>
            <div id="trash-list" style="max-height:50vh;overflow:auto;">Cargando…</div>
            <div style="display:flex;justify-content:flex-end;gap:12px;padding-top:1rem;border-top:1px solid #333;margin-top:1rem;">
                <button id="trash-empty-btn" class="btn-danger" style="display:none;">Vaciar papelera</button>
            </div>
        </div>`;
        document.body.appendChild(modal);
        modal.querySelector('.close-button').addEventListener('click', () => modal.remove());

        const renderList = async () => {
            const listEl = modal.querySelector('#trash-list');
            const emptyBtn = modal.querySelector('#trash-empty-btn');
            const rows = await api.listDeletedFlights();
            if (!rows.length) {
                listEl.innerHTML = '<p style="color:#666;padding:1rem 0;">La papelera está vacía.</p>';
                emptyBtn.style.display = 'none';
                return;
            }
            emptyBtn.style.display = '';
            listEl.innerHTML = rows.map(r => {
                const fecha = r.fecha ? r.fecha.split('-').reverse().join('/') : '—';
                const borrado = r.deleted_at ? new Date(r.deleted_at).toLocaleDateString('es-CL') : '';
                const ruta = [r.desde, r.hasta].filter(Boolean).join('–');
                return `
                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 6px;border-bottom:1px solid #222;font-size:13px;">
                    <div style="color:#ccc;min-width:0;">
                        ${fecha} · ${r.aeronave_marca_modelo || ''} ${r.matricula_aeronave || ''} · ${ruta} · ${r.duracion_total || 0} hrs
                        <div style="color:#666;font-size:11px;">Eliminado el ${borrado}</div>
                    </div>
                    <button data-restore="${r.id}" class="btn-secondary" style="padding:6px 12px;font-size:12px;flex-shrink:0;">Restaurar</button>
                </div>`;
            }).join('');
            listEl.querySelectorAll('[data-restore]').forEach(btn => {
                btn.addEventListener('click', async () => {
                    btn.disabled = true;
                    btn.textContent = 'Restaurando…';
                    const ok = await api.restoreFlight(btn.dataset.restore);
                    if (ok) {
                        ui.showNotification('Vuelo restaurado.', 'success');
                        render.dashboard();
                        await renderList();
                    } else {
                        ui.showNotification('No se pudo restaurar el vuelo.', 'error');
                        btn.disabled = false;
                        btn.textContent = 'Restaurar';
                    }
                });
            });
        };

        modal.querySelector('#trash-empty-btn').addEventListener('click', async () => {
            if (!confirm('¿Vaciar la papelera? Los vuelos se eliminarán definitivamente y NO podrán restaurarse.')) return;
            const ok = await api.emptyTrash();
            if (ok) {
                ui.showNotification('Papelera vaciada.', 'success');
                await renderList();
            } else {
                ui.showNotification('Error al vaciar la papelera.', 'error');
            }
        });

        await renderList();
    },

    toggleColGroup: (labelEl, childrenId) => {
        // preventDefault evita que el click en el label marque/desmarque el checkbox del grupo dos veces
        const groupCb = labelEl.querySelector('[data-group-toggle]');
        const childrenDiv = document.getElementById(childrenId);
        if (!groupCb || !childrenDiv) return;
        // El estado del checkbox ya fue actualizado por el click nativo — propagamos a los hijos
        setTimeout(() => {
            childrenDiv.querySelectorAll('[data-hide-col]').forEach(cb => { cb.checked = groupCb.checked; });
        }, 0);
    },

    applyColVisibility: () => {
        const hidden = new Set();
        document.querySelectorAll('#col-visibility-panel [data-hide-col]').forEach(cb => {
            if (!cb.checked) hidden.add(cb.dataset.hideCol);
        });
        logbookState.hiddenColumns = hidden;
        userProfile.hiddenColumns = [...hidden];
        document.getElementById('col-visibility-panel').style.display = 'none';
        render.detailedLog();
    },

    resetColVisibility: () => {
        document.querySelectorAll('#col-visibility-panel [data-hide-col]').forEach(cb => { cb.checked = true; });
        document.querySelectorAll('#col-visibility-panel [data-group-toggle]').forEach(cb => { cb.checked = true; });
        logbookState.hiddenColumns = new Set();
        userProfile.hiddenColumns = [];
        document.getElementById('col-visibility-panel').style.display = 'none';
        render.detailedLog();
    },

    refreshDashboardSlots: () => {
        // count = total de tiles (incluyendo la fija "Horas Totales")
        // → slots seleccionables = count - 1
        const count = parseInt(document.getElementById('dashboard-card-count')?.value) || 8;
        const slotsCount = count - 1;
        const container = document.getElementById('dashboard-cards-config-container');
        if (!container) return;
        container.innerHTML = '';
        DASHBOARD_CARDS.filter(c => c.isFixed).forEach(card => {
            container.innerHTML += `<div class="card-slot fixed"><label>Tile 1 (Fija)</label><p>${card.label}</p></div>`;
        });
        const defaultSelection = ['picHours', 'totalLandings', 'ifrHours', 'soloHours', 'xcHours', 'nightHours', 'nightLandings'];
        const userSelection = userProfile.dashboardCards?.length ? userProfile.dashboardCards : defaultSelection;
        const availableOptions = DASHBOARD_CARDS.filter(c => !c.isFixed);
        for (let i = 0; i < slotsCount; i++) {
            const slotEl = document.createElement('div');
            slotEl.className = 'card-slot';
            const optionsHtml = availableOptions.map(opt => `<option value="${opt.id}" ${userSelection[i] === opt.id ? 'selected' : ''}>${opt.label}</option>`).join('');
            slotEl.innerHTML = `<label>Tile ${i + 2}</label><select id="card-slot-select-${i}">${optionsHtml}</select>`;
            container.appendChild(slotEl);
        }
    },

    // --- FORMATO DE BITÁCORA (vuelos por página) ---
    renderPaginaConfigRows: (config) => {
        const container = document.getElementById('pagina-config-rows');
        if (!container) return;
        const ranges = (config?.length ? config : [{ desde: 1, vuelosPorPagina: 8 }])
            .slice().sort((a, b) => a.desde - b.desde);
        container.innerHTML = '';
        ranges.forEach((range, i) => {
            const isFirst = i === 0;
            const isLast = i === ranges.length - 1;
            const hastaLabel = isLast ? 'en adelante' : `hasta la ${Math.max((ranges[i + 1]?.desde || range.desde + 1) - 1, range.desde)}`;
            const row = document.createElement('div');
            row.className = 'pagina-config-row';
            row.dataset.index = i;
            row.innerHTML = `
                <div class="pcr-field">
                    <label>Desde página</label>
                    <input type="number" class="pcr-desde" min="1" step="1" value="${range.desde}" ${isFirst ? 'disabled' : ''}>
                </div>
                <div class="pcr-hasta">${hastaLabel}</div>
                <div class="pcr-field">
                    <label>Vuelos por página</label>
                    <input type="number" class="pcr-vuelos" min="1" step="1" value="${range.vuelosPorPagina || 8}">
                </div>
                ${ranges.length > 1 ? `<button type="button" class="pcr-remove" data-index="${i}" title="Eliminar rango">✕</button>` : ''}
            `;
            container.appendChild(row);
        });
    },

    _readPaginaConfigRows: () => {
        const rows = document.querySelectorAll('#pagina-config-rows .pagina-config-row');
        return Array.from(rows).map(row => ({
            desde: parseInt(row.querySelector('.pcr-desde')?.value) || 1,
            vuelosPorPagina: parseInt(row.querySelector('.pcr-vuelos')?.value) || 8,
        })).sort((a, b) => a.desde - b.desde);
    },

    // Actualiza solo el texto "hasta la X" de cada fila sin reconstruir los
    // inputs (evita que el usuario pierda el foco mientras escribe "desde").
    _updatePaginaHastaLabels: () => {
        const rows = document.querySelectorAll('#pagina-config-rows .pagina-config-row');
        const desdes = Array.from(rows).map(row => parseInt(row.querySelector('.pcr-desde')?.value) || 1);
        rows.forEach((row, i) => {
            const hastaEl = row.querySelector('.pcr-hasta');
            if (!hastaEl) return;
            const isLast = i === rows.length - 1;
            hastaEl.textContent = isLast ? 'en adelante' : `hasta la ${Math.max(desdes[i + 1] - 1, desdes[i])}`;
        });
    },

    addPaginaConfigRow: () => {
        const ranges = app._readPaginaConfigRows();
        const lastPage = flightData.reduce((max, f) => Math.max(max, parseInt(f['Pagina Bitacora a Replicar']) || 0), 0);
        const last = ranges[ranges.length - 1];
        const nextDesde = Math.max(lastPage + 1, (last?.desde || 0) + 1);
        ranges.push({ desde: nextDesde, vuelosPorPagina: 8 });
        app.renderPaginaConfigRows(ranges);
        app._setSettingsDirty(true);
    },

    removePaginaConfigRow: (index) => {
        const ranges = app._readPaginaConfigRows();
        if (ranges.length <= 1) return;
        ranges.splice(index, 1);
        app.renderPaginaConfigRows(ranges);
        app._setSettingsDirty(true);
    },

    trackFlightValues: (data) => {
        const stored = JSON.parse(localStorage.getItem('flightLogFrequentValues') || '{}');
        const textFields = [['aeronave', data.aeronave], ['matricula', data.matricula], ['desde', data.desde], ['hasta', data.hasta], ['approaches-tip', data.approaches?.tipo]];
        textFields.forEach(([field, val]) => {
            if (!val) return;
            const key = val.toUpperCase();
            if (!stored[field]) stored[field] = {};
            stored[field][key] = (stored[field][key] || 0) + 1;
        });
        if (data.observaciones?.trim()) {
            const obs = data.observaciones.trim();
            if (!stored['observaciones']) stored['observaciones'] = {};
            stored['observaciones'][obs] = (stored['observaciones'][obs] || 0) + 1;
        }
        localStorage.setItem('flightLogFrequentValues', JSON.stringify(stored));
        app.updateDataLists();
    },

    updateDataLists: () => {
        const stored = JSON.parse(localStorage.getItem('flightLogFrequentValues') || '{}');
        [['aeronave', 'datalist-aeronave'], ['matricula', 'datalist-matricula'], ['desde', 'datalist-desde'], ['hasta', 'datalist-hasta'], ['approaches-tip', 'datalist-approaches-tip']].forEach(([field, listId]) => {
            const dl = document.getElementById(listId);
            if (!dl) return;
            const values = Object.entries(stored[field] || {}).sort((a, b) => b[1] - a[1]).slice(0, 10);
            dl.innerHTML = values.map(([v]) => `<option value="${v}">`).join('');
        });
        // Dropdown de observaciones (textarea)
        const obsArea = document.getElementById('observaciones');
        const obsSug = document.getElementById('obs-suggestions');
        if (obsArea && obsSug && !obsArea.dataset.acBound) {
            obsArea.dataset.acBound = '1';
            const obsValues = () => Object.entries(stored['observaciones'] || {}).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([v]) => v);
            obsArea.addEventListener('input', () => {
                const q = obsArea.value.toLowerCase();
                const matches = obsValues().filter(v => v.toLowerCase().includes(q));
                if (!q || matches.length === 0) { obsSug.style.display = 'none'; return; }
                obsSug.innerHTML = matches.map(v => `<div class="obs-suggestion-item" style="padding:8px 12px; cursor:pointer; font-size:13px; border-bottom:1px solid var(--border-color,#222);">${v}</div>`).join('');
                obsSug.style.display = 'block';
                obsSug.querySelectorAll('.obs-suggestion-item').forEach(item => {
                    item.addEventListener('mousedown', (e) => { e.preventDefault(); obsArea.value = item.textContent; obsSug.style.display = 'none'; });
                });
            });
            obsArea.addEventListener('blur', () => setTimeout(() => { obsSug.style.display = 'none'; }, 150));
        }
    },

    updateSortButtonText: () => {
        const sortOptions = document.querySelectorAll('#sort-order-menu .sort-option');
        sortOptions.forEach(opt => {
            opt.classList.toggle('active', opt.dataset.sort === logbookState.sortOrder);
        });
    },

    _setSettingsDirty: (dirty) => {
        document.querySelectorAll('.settings-save-btn').forEach(btn => {
            btn.disabled = !dirty;
        });
    },

    saveSettings: async () => {
        const cardCount = parseInt(document.getElementById('dashboard-card-count')?.value) || 8;
        const selectedCards = [];
        for (let i = 0; i < cardCount - 1; i++) {
            const selectEl = document.getElementById(`card-slot-select-${i}`);
            if (selectEl) selectedCards.push(selectEl.value);
        }
        const paginaConfig = app._readPaginaConfigRows();
        if (paginaConfig[0]?.desde !== 1) {
            ui.showNotification("El primer rango de Formato de Bitácora debe empezar en la página 1.", "error");
            return;
        }
        for (let i = 1; i < paginaConfig.length; i++) {
            if (paginaConfig[i].desde <= paginaConfig[i - 1].desde) {
                ui.showNotification("Las páginas de inicio de Formato de Bitácora deben ser distintas y crecientes.", "error");
                return;
            }
        }
        if (paginaConfig.some(r => !(r.vuelosPorPagina >= 1))) {
            ui.showNotification("Vuelos por página debe ser al menos 1 en Formato de Bitácora.", "error");
            return;
        }

        const profileToSave = {
            dataSource: 'supabase',
            personal: {},
            licenses: {},
            dashboardCards: selectedCards,
            dashboardCardCount: cardCount,
            hiddenColumns: [...(logbookState.hiddenColumns || [])],
            backupRetentionDays: document.getElementById('backup-retention-select')?.value,
            hoursFormat: document.querySelector('input[name="hoursFormat"]:checked')?.value || 'decimal',
            paginaConfig,
        };
        if (!profileValidator.validateProfileForm()) {
            ui.showNotification("Corrige los errores en Datos Personales.", "error");
            return;
        }
        document.querySelectorAll('#pilot-data-form .personal-data-item input, #pilot-data-form .personal-data-item select').forEach(input => {
            profileToSave.personal[input.id] = input.value;
        });
        profileToSave.licenses = { dgac: licenseSystem.getData() };
        profileToSave.userRole = licenseSystem.getUserRole();
        userProfile = profileToSave;
        await api.saveProfile(userProfile);
        app._setSettingsDirty(false);
        ui.updateFormForRole();
        render.dashboard();
        ui.showNotification("¡Configuración guardada!", "success");
        window.dispatchEvent(new CustomEvent('settings-saved'));
    },

    loadSettings: () => {
        if (userProfile.personal) {
            Object.keys(userProfile.personal).forEach(id => {
                const i = document.getElementById(id);
                if (i) i.value = userProfile.personal[id];
            });
        }
        const savedLicencias = userProfile.licenses?.dgac || [];
        licenseSystem._onDataChange = () => app._setSettingsDirty(true);
        licenseSystem.init('licenses-container', savedLicencias);
        app._setSettingsDirty(false);

        const countSelect = document.getElementById('dashboard-card-count');
        if (countSelect) countSelect.value = userProfile.dashboardCardCount || 8;
        app.refreshDashboardSlots();

        app.renderPaginaConfigRows(userProfile.paginaConfig);

        // Email auto-fill desde cuenta autenticada
        const emailInput = document.getElementById('profile-email');
        if (emailInput && !emailInput.value && currentUser?.email) {
            emailInput.value = currentUser.email;
        }

        // Init formato de horas
        const hoursFormat = userProfile.hoursFormat || 'decimal';
        const hoursRadio = document.querySelector(`input[name="hoursFormat"][value="${hoursFormat}"]`);
        if (hoursRadio) hoursRadio.checked = true;
        const hoursSelect = document.getElementById('hoursFormatSelector');
        if (hoursSelect) hoursSelect.value = hoursFormat;

        // Init columnas ocultas
        logbookState.hiddenColumns = new Set(userProfile.hiddenColumns || []);
        document.querySelectorAll('[data-hide-col]').forEach(cb => {
            cb.checked = !logbookState.hiddenColumns.has(cb.dataset.hideCol);
        });
        if (userProfile.backupRetentionDays) document.getElementById('backup-retention-select').value = userProfile.backupRetentionDays;
        ui.showBackupFolderPath();
        ui.updateFormForRole();
        profileValidator.initProfileForm();

        const planDisplay = document.getElementById('plan-status-display');
        miCuenta.init();
        if (planDisplay) {
            if (plan.isPro()) {
                const expires = userProfile.planExpiresAt
                    ? `Vence: ${new Date(userProfile.planExpiresAt).toLocaleDateString('es-CL')}`
                    : 'Sin vencimiento';

                let autopayNote = '';
                let cancelBtn = '';
                if (plan.isSubscribed()) {
                    autopayNote = `<div style="color:#4a9a4a; font-size:12px;">Cargo automático activo</div>`;
                    cancelBtn = `<button onclick="plan.cancelSubscription()" style="margin-left:auto; background:transparent; border:1px solid #333; color:#888; border-radius:6px; padding:6px 12px; font-size:12px; cursor:pointer;">Cancelar suscripción</button>`;
                } else if (userProfile.flowSubscriptionStatus === 'cancelled') {
                    autopayNote = `<div style="color:#888; font-size:12px;">Cargo automático cancelado — se cancelará al vencer</div>`;
                }

                planDisplay.innerHTML = `
                    <div style="display:flex; align-items:center; gap:12px; padding:12px 16px; background:#1c1a10; border:1px solid #c9a84c; border-radius:8px;">
                        <span style="font-size:20px;">✈</span>
                        <div>
                            <div style="color:#c9a84c; font-weight:700; font-size:15px;">Plan Pro</div>
                            <div style="color:#888; font-size:12px;">${expires}</div>
                            ${autopayNote}
                        </div>
                        ${cancelBtn}
                    </div>`;
            } else {
                planDisplay.innerHTML = `
                    <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 16px; background:#1a1a1a; border:1px solid #333; border-radius:8px;">
                        <div>
                            <div style="color:#aaa; font-weight:600; font-size:15px;">Plan Lite</div>
                            <div style="color:#666; font-size:12px;">Funciones limitadas</div>
                        </div>
                        <button onclick="plan.showUpgradeScreen()" style="background:#c9a84c; color:#000; border:none; border-radius:6px; padding:8px 16px; font-weight:700; font-size:13px; cursor:pointer;">Actualizar a Pro</button>
                    </div>`;
            }
        }
    },

    handleFlightReview: () => {
        const result = ui.validateAndGetData();
        if (result.isValid) { render.flightPreview(result.data); ui.goToStep(3); }
    },

    handleFlightSubmit: async (e) => {
        e.preventDefault();
        const submitBtn = e.target.querySelector('.submit-btn');
        if (!submitBtn || submitBtn.disabled) return;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Guardando...';

        const result = ui.validateAndGetData();
        if (result.isValid) {
            const isEditing = !!logbookState.editingFlightId;
            try {
                const success = isEditing
                    ? await api.updateFlight(logbookState.editingFlightId, result.data)
                    : await api.saveFlight(result.data);
                if (success) {
                    ui.showNotification(`¡Vuelo ${isEditing ? 'actualizado' : 'guardado'}!`, "success");
                    app.trackFlightValues(result.data);
                    const savedId = isEditing ? logbookState.editingFlightId : flightData[0]?.id;
                    ui.resetFlightForm();
                    addFlightModal.close();
                    setTimeout(() => {
                        ui.showView('view-logbook');
                        render.detailedLog();
                        if (savedId) addFlightModal.highlightRow(savedId);
                    }, 300);
                }
            } catch (error) {
                console.error(error);
                alert("Error: " + error.message);
                submitBtn.disabled = false;
            }
        } else {
            submitBtn.disabled = false;
        }
    },
};

// --- Instalación PWA (Add to Home Screen sin pasar por tiendas) ---
const pwaInstall = {
    _deferredPrompt: null,
    _DISMISS_KEY: 'pwaInstallDismissedAt',
    _DISMISS_DAYS: 14,

    init: () => {
        if (pwaInstall._isStandalone()) return;

        // Se registra ya (no dentro de app.initialize) porque el navegador puede
        // disparar el evento apenas carga la página, antes de que termine el auth.
        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();
            pwaInstall._deferredPrompt = e;
            if (pwaInstall._shouldShow()) pwaInstall._showBanner();
        });

        window.addEventListener('appinstalled', () => {
            pwaInstall._deferredPrompt = null;
            pwaInstall._hideBanner();
            localStorage.removeItem(pwaInstall._DISMISS_KEY);
        });

        document.getElementById('pwa-install-btn')?.addEventListener('click', async () => {
            if (!pwaInstall._deferredPrompt) return;
            pwaInstall._deferredPrompt.prompt();
            await pwaInstall._deferredPrompt.userChoice;
            pwaInstall._deferredPrompt = null;
            pwaInstall._hideBanner();
        });

        document.getElementById('pwa-install-dismiss')?.addEventListener('click', () => {
            localStorage.setItem(pwaInstall._DISMISS_KEY, Date.now().toString());
            pwaInstall._hideBanner();
        });
    },

    _isStandalone: () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true,

    _shouldShow: () => {
        const dismissedAt = parseInt(localStorage.getItem(pwaInstall._DISMISS_KEY) || '0', 10);
        if (!dismissedAt) return true;
        const daysSince = (Date.now() - dismissedAt) / (1000 * 60 * 60 * 24);
        return daysSince >= pwaInstall._DISMISS_DAYS;
    },

    _showBanner: () => document.getElementById('pwa-install-banner')?.classList.remove('hidden'),
    _hideBanner: () => document.getElementById('pwa-install-banner')?.classList.add('hidden'),
};
pwaInstall.init();

window.addEventListener('load', async () => {
    const ok = await auth.init();
    if (ok) await app.initialize();
});