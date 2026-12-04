let boards = [];
let activeBoardId = localStorage.getItem('ai_active_board_id'); // fixed legacy ai_active_board
let activeCardId = null;
let activeTargetListId = null;
let isGlobalDragging = false;
let isFirebaseSynced = false;
const thisClientId = Math.random().toString(36).substr(2, 9);

// Migration from the old mixed storage 'ai_accounts_lists'
let rawOldListsData = localStorage.getItem('ai_accounts_lists');
let rawPrivate = localStorage.getItem('ai_private_boards');

// Fallback init
if (rawPrivate) {
    boards = JSON.parse(rawPrivate);
} else if (rawOldListsData) {
    let oldBoards = JSON.parse(rawOldListsData);
    boards = oldBoards.filter(b => b.type !== 'social_scheduler');
    localStorage.setItem('ai_private_boards', JSON.stringify(boards));
}

function ensureBoardStructure() {
    boards.forEach(b => {
        if (!b.type) {
            if (b.title.trim().toLowerCase() === 'managing') b.type = 'kanban';
            else b.type = 'timer';
        }
        if (b.type === 'kanban' && !b.lists) {
            b.lists = [
                { id: 'list-' + Date.now(), title: b.title, cards: (b.cards || []), x: 40, y: 80 }
            ];
            delete b.cards;
        }
        if (b.type === 'kanban') {
            b.connections = b.connections || [];
            b.lists.forEach((l, i) => {
                if (l.x === undefined) l.x = 40 + (i * 340);
                if (l.y === undefined) l.y = 80;
                if (!l.cards) l.cards = [];
            });
        }
    });

    if (!activeBoardId && boards.length > 0) activeBoardId = boards[0].id;
}
ensureBoardStructure();

// FIREBASE INITIALIZATION
let fdb = null;
if (typeof firebase !== 'undefined') {
    if (!firebase.apps.length) {
        firebase.initializeApp({
            apiKey: "AIzaSyC7Ty_uaB7VE8ucSPS6ZlMNFAcnM-qpagk",
            authDomain: "managing-work-live.firebaseapp.com",
            databaseURL: "https://managing-work-live-default-rtdb.europe-west1.firebasedatabase.app",
            projectId: "managing-work-live",
            storageBucket: "managing-work-live.firebasestorage.app",
            messagingSenderId: "402823749331",
            appId: "1:402823749331:web:27b250c52a49db6091be26"
        });
    }
    fdb = firebase.database();
}

// Each person keeps their own zoom and pan on this device. The shared board in Firebase
// still carries a camera, but other people's zoom no longer moves your board (that made it jump).
const LOCAL_CAMERAS_KEY = 'managing_local_cameras';
function readLocalCameras() {
    try { return JSON.parse(localStorage.getItem(LOCAL_CAMERAS_KEY) || '{}') || {}; } catch (e) { return {}; }
}
function rememberLocalCameras() {
    const map = readLocalCameras();
    (boards || []).forEach(b => {
        if (b && b.id && b.camera) map[b.id] = { x: b.camera.x, y: b.camera.y, z: b.camera.z };
    });
    try { localStorage.setItem(LOCAL_CAMERAS_KEY, JSON.stringify(map)); } catch (e) {}
}
function applyLocalCameras() {
    const map = readLocalCameras();
    (boards || []).forEach(b => {
        if (b && b.id && map[b.id]) b.camera = { x: map[b.id].x, y: map[b.id].y, z: map[b.id].z };
    });
}

function initFirebaseSync() {
    if (!fdb) return;
    const rootRef = fdb.ref('agency_trello_app_data');
    
    // Optimistic UI: Render whatever we have in localStorage immediately.
    if (!localStorage.getItem(LOCAL_CAMERAS_KEY)) rememberLocalCameras();
    ensureBoardStructure();
    if (typeof render === 'function') render();
    if (typeof initKanbanPan === 'function') initKanbanPan();

    rootRef.once('value').then(snap => {
        const remoteData = snap.val();
        
        const firebaseStr = (obj) => JSON.stringify(obj, (k, v) => (Array.isArray(v) && v.length === 0) ? undefined : v);

        if (remoteData && remoteData.boards) {
            const localStr = firebaseStr(boards);

            // Server has data, use it! (but keep this device's own zoom/pan)
            boards = remoteData.boards;
            applyLocalCameras();
            const remoteStr = firebaseStr(boards);
            activeBoardId = remoteData.activeBoardId || activeBoardId;

            // ALWAYS ensure board structure since Firebase strips empty arrays like list.cards = []
            ensureBoardStructure();

            localStorage.setItem('ai_private_boards', JSON.stringify(boards));
            localStorage.setItem('ai_active_board_id', activeBoardId || '');
            
            // Sync credentials from cloud
            if (remoteData.settings) {
                if (remoteData.settings.trelloKey) { localStorage.setItem('trelloKey', remoteData.settings.trelloKey); trelloKey = remoteData.settings.trelloKey; }
                if (remoteData.settings.trelloToken) { localStorage.setItem('trelloToken', remoteData.settings.trelloToken); trelloToken = remoteData.settings.trelloToken; }
                if (remoteData.settings.pipedriveDomain) { localStorage.setItem('pipedriveDomain', remoteData.settings.pipedriveDomain); pipedriveDomain = remoteData.settings.pipedriveDomain; }
                if (remoteData.settings.pipedriveToken) { localStorage.setItem('pipedriveToken', remoteData.settings.pipedriveToken); pipedriveToken = remoteData.settings.pipedriveToken; }
            }
            
            // Only re-render if the cloud actually has different data than what we optimistically rendered
            if (localStr !== remoteStr) {
                if (typeof render === 'function') render();
                if (typeof initKanbanPan === 'function') initKanbanPan();
            }
        } else {
            // Server has NO data! This is the virgin DB.
            // Seed it with current localhost data (if we have boards).
            if (boards.length > 0) {
                // IMPORTANT: Firebase RTDB crashes immediately if the object contains 'undefined'. 
                // We must forcefully stringify and parse to strip all undefined keys.
                const cleanState = JSON.parse(JSON.stringify({
                    boards: boards,
                    activeBoardId: activeBoardId || null,
                    settings: {
                        trelloKey: localStorage.getItem('trelloKey') || '',
                        trelloToken: localStorage.getItem('trelloToken') || '',
                        pipedriveDomain: localStorage.getItem('pipedriveDomain') || '',
                        pipedriveToken: localStorage.getItem('pipedriveToken') || ''
                    }
                }));
                rootRef.set(cleanState).catch(e => console.error("Firebase initial dump error:", e));
            }
        }
        
        isFirebaseSynced = true;

        
        // Listen for realtime remote changes (from other tabs / browsers)
        rootRef.on('value', (snapshot) => {
            if (!isFirebaseSynced) return; 
            const updated = snapshot.val();
            
            // Ignore echoes of our own writes since we already applied them optimistically.
            // This prevents race conditions where rapid rapid panning saves old camera coordinates 
            // that arrive back out-of-sync and snap the user back.
            if (updated && updated.lastWriterTarget === thisClientId) {
                return;
            }
            
            if (updated && updated.boards) {
                const localStr = firebaseStr(boards);
                
                // Always ensure structure to inject missing Firebase arrays for incoming updates
                boards = updated.boards;
                applyLocalCameras(); // someone else's zoom/pan must not move this screen
                const remoteStr = firebaseStr(boards);
                activeBoardId = updated.activeBoardId || activeBoardId;
                ensureBoardStructure();
                
                // Simple delta check for rendering
                if (localStr !== remoteStr) {
                    if (typeof render === 'function') render();
                }
                
                // Keep credentials softly refreshed
                if (updated.settings) {
                    if (updated.settings.trelloKey && updated.settings.trelloKey !== trelloKey) { localStorage.setItem('trelloKey', updated.settings.trelloKey); trelloKey = updated.settings.trelloKey; }
                    if (updated.settings.trelloToken && updated.settings.trelloToken !== trelloToken) { localStorage.setItem('trelloToken', updated.settings.trelloToken); trelloToken = updated.settings.trelloToken; }
                    if (updated.settings.pipedriveDomain && updated.settings.pipedriveDomain !== pipedriveDomain) { localStorage.setItem('pipedriveDomain', updated.settings.pipedriveDomain); pipedriveDomain = updated.settings.pipedriveDomain; }
                    if (updated.settings.pipedriveToken && updated.settings.pipedriveToken !== pipedriveToken) { localStorage.setItem('pipedriveToken', updated.settings.pipedriveToken); pipedriveToken = updated.settings.pipedriveToken; }
                }
            }
        });
    }).catch(err => {
        console.error("Firebase sync failed:", err);
        isFirebaseSynced = false;
    });
}

function saveState() {
    rememberLocalCameras();
    boards.forEach(board => {
        if (board.lists && board.connections) {
            // Garbage collect totally orphaned tracker lists
            const listsToRemove = [];
            board.lists.forEach(l => {
                const isTracker = l.trelloListId || l.trelloTasksListId || l.trelloTasks2ListId || l.pipedriveStageId || l.trackerType;
                if (isTracker) {
                    const hasEdges = board.connections.some(c => c.source === l.id || c.target === l.id);
                    if (!hasEdges) listsToRemove.push(l.id);
                }
            });
            if (listsToRemove.length > 0) {
                board.lists = board.lists.filter(l => !listsToRemove.includes(l.id));
            }
        }
    });
    
    // Save locally
    localStorage.setItem('ai_private_boards', JSON.stringify(boards));
    localStorage.setItem('ai_active_board_id', activeBoardId || '');
    
    // Save to Firebase backend
    if (fdb && isFirebaseSynced) {
        const cleanState = JSON.parse(JSON.stringify({
            lastWriterTarget: thisClientId,
            boards: boards,
            activeBoardId: activeBoardId || null,
            settings: {
                trelloKey: localStorage.getItem('trelloKey') || '',
                trelloToken: localStorage.getItem('trelloToken') || '',
                pipedriveDomain: localStorage.getItem('pipedriveDomain') || '',
                pipedriveToken: localStorage.getItem('pipedriveToken') || ''
            }
        }));
        fdb.ref('agency_trello_app_data').set(cleanState).catch(e => console.error("Firebase saveState error:", e));
    }
    
    // Once migrated successfully, delete the old mixed state string to save local space
    if (localStorage.getItem('ai_accounts_lists')) {
        localStorage.removeItem('ai_accounts_lists');
    }
}

function ensureCardChecklist(card) {
    if (!card) return [];
    if (!Array.isArray(card.serviceChecklist)) {
        const legacyChecklist = Array.isArray(card.services)
            ? card.services
                .filter(item => item && typeof item === 'object' && typeof item.name === 'string')
                .map(item => ({ text: item.name.trim(), checked: !!item.checked }))
                .filter(item => item.text)
            : [];
        card.serviceChecklist = legacyChecklist;
    }
    card.serviceChecklist = card.serviceChecklist
        .map(item => {
            if (typeof item === 'string') {
                const text = item.trim();
                return text ? { text, checked: false, comment: '', showComment: false } : null;
            }
            if (!item || typeof item !== 'object') return null;
            const text = typeof item.text === 'string'
                ? item.text.trim()
                : (typeof item.name === 'string' ? item.name.trim() : '');
            if (!text) return null;
            return { 
                text, 
                checked: !!item.checked,
                comment: typeof item.comment === 'string' ? item.comment : '',
                showComment: !!item.showComment
            };
        })
        .filter(Boolean);
    return card.serviceChecklist;
}

function cloneCardChecklist(card) {
    return ensureCardChecklist(card).map(item => ({ text: item.text, checked: !!item.checked }));
}

function renderCardChecklistEditor(card, options = {}) {
    const servicesList = document.getElementById('servicesList');
    const servicesItemInput = document.getElementById('servicesItemInput');
    const addServicesItemBtn = document.getElementById('addServicesItemBtn');
    if (!servicesList || !servicesItemInput || !addServicesItemBtn) return;

    const checklist = ensureCardChecklist(card);
    servicesList.innerHTML = '';

    if (checklist.length === 0) {
        const emptyState = document.createElement('div');
        emptyState.textContent = options.emptyText || 'No service items yet. Add the agreed services below.';
        emptyState.style.fontSize = '13px';
        emptyState.style.color = '#5e6c84';
        emptyState.style.fontStyle = 'italic';
        servicesList.appendChild(emptyState);
    } else {
        checklist.forEach((item, index) => {
            const row = document.createElement('div');
            row.className = 'nc-service-row' + (item.checked ? ' nc-is-checked' : '');

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'nc-modal-cb';
            checkbox.checked = !!item.checked;
            checkbox.onchange = () => {
                const isChecked = checkbox.checked;
                textInput.classList.toggle('nc-done', isChecked);
                checklist[index].checked = isChecked;
                saveState();
                setTimeout(() => {
                    render();
                    renderCardChecklistEditor(card, options);
                }, 0);
            };

            const textInput = document.createElement('input');
            textInput.type = 'text';
            textInput.value = item.text;
            textInput.placeholder = 'Describe the service';
            textInput.className = 'nc-service-text' + (item.checked ? ' nc-done' : '');
            textInput.oninput = () => {
                checklist[index].text = textInput.value;
            };
            textInput.onblur = () => {
                const value = textInput.value.trim();
                let needsRender = false;
                if (!value) {
                    checklist.splice(index, 1);
                    needsRender = true;
                } else {
                    if (checklist[index].text !== value) {
                        checklist[index].text = value;
                    }
                }
                saveState();
                if (needsRender) {
                    setTimeout(() => {
                        render();
                        renderCardChecklistEditor(card, options);
                    }, 0);
                }
            };
            textInput.onkeydown = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    textInput.blur();
                }
            };

            const deleteBtn = document.createElement('button');
            deleteBtn.type = 'button';
            deleteBtn.textContent = '×';
            deleteBtn.className = 'nc-del-btn';
            if(deleteBtn) deleteBtn.onclick = () => {
                checklist.splice(index, 1);
                saveState();
                render();
                renderCardChecklistEditor(card, options);
            };

            row.appendChild(checkbox);
            row.appendChild(textInput);
            row.appendChild(deleteBtn);
            servicesList.appendChild(row);
        });
    }

    const handleAddService = () => {
        const value = servicesItemInput.value.trim();
        if (!value) return;
        checklist.push({ text: value, checked: false });
        servicesItemInput.value = '';
        saveState();
        render();
        renderCardChecklistEditor(card, options);
        servicesItemInput.focus();
    };

    if(addServicesItemBtn) addServicesItemBtn.onclick = handleAddService;
    addServicesItemBtn.onmousedown = (e) => {
        e.preventDefault();
        handleAddService();
    };

    servicesItemInput.onkeydown = (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            handleAddService();
        }
    };
}

// DOM Elements
const appContainer = document.getElementById('appContainer');

window.globalDeleteTargetId = null;
window.globalDeleteStepCount = 0;

window.promptSecureDelete = function(bId, bTitle) {
    if (boards.length <= 1) {
        alert("لا يمكنك حذف المساحة الوحيدة المتبقية.");
        return;
    }
    window.globalDeleteTargetId = bId;
    window.globalDeleteStepCount = 0;
    
    let dm = document.getElementById('secureDeleteModal');
    if (!dm) {
        dm = document.createElement('div');
        dm.id = 'secureDeleteModal';
        dm.className = 'modal-overlay';
        dm.innerHTML = `
            <div class="modal-content" style="text-align: center; max-width: 380px;">
                <div class="modal-header" style="justify-content: center; flex-direction: column; border-bottom: none; padding-bottom: 0;">
                    <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-bottom: 12px;"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
                    <h3 style="color: #ef4444; font-size: 20px;">تأكيد مسح المساحة المتقدم</h3>
                    <p style="color: #4a5568; font-size: 14px; margin-top: 8px;">هل أنت متأكد أنك تريد حذف: <strong id="secureDeleteTitle" style="color: #172b4d;"></strong>؟</p>
                </div>
                <div class="modal-body" style="display: flex; flex-direction: column; gap: 12px; margin-top: 16px;">
                    <div id="secureDeleteMsg" style="font-size: 13px; font-weight: 600; color: #1a202c; min-height: 44px; display: flex; align-items: center; justify-content: center; background: #fff5f5; padding: 4px; border-radius: 6px; border: 1px dashed #feb2b2;"></div>
                    <button id="secureDeleteBtn" style="background: #ef4444; color: #fff; padding: 14px; border-radius: 6px; border: none; font-size: 15px; font-weight: 700; cursor: pointer; transition: all 0.2s; user-select: none; box-shadow: 0 4px 6px rgba(239, 68, 68, 0.2);">انقر هنا 3 مرات متتالية بالماوس للحذف</button>
                    <button onclick="document.getElementById('secureDeleteModal').classList.remove('active')" style="background: transparent; color: #718096; padding: 10px; border-radius: 6px; border: none; font-weight: 600; cursor: pointer; font-size: 13px; text-decoration: underline;">تراجع وإغلاق النافذة</button>
                </div>
            </div>
        `;
        document.body.appendChild(dm);
        
        const btn = document.getElementById('secureDeleteBtn');
        if(btn) btn.addEventListener('keydown', (e) => {
            e.preventDefault();
        });
        
        if(btn) btn.onclick = (e) => {
            if (e.detail === 0 || (e.clientX === 0 && e.clientY === 0) || !e.isTrusted) {
                return;
            }
            window.globalDeleteStepCount++;
            const msgEl = document.getElementById('secureDeleteMsg');
            if (window.globalDeleteStepCount === 1) {
                btn.style.background = '#dc2626';
                btn.style.transform = 'scale(0.98)';
                setTimeout(() => btn.style.transform = 'none', 100);
                msgEl.textContent = 'تأكيد 1/3: لا يمكن التراجع عن هذا الإجراء إطلاقا.';
                btn.textContent = 'انقر مرة أخرى (تبقت نقرتان بالماوس)';
            } else if (window.globalDeleteStepCount === 2) {
                btn.style.background = '#b91c1c';
                btn.style.transform = 'scale(0.96)';
                setTimeout(() => btn.style.transform = 'none', 100);
                msgEl.textContent = 'تأكيد 2/3: سيتم مسح جميع بيانات العميل و المنشورات تماماً.';
                btn.textContent = 'انقر للحذف النهائي والكامل';
            } else if (window.globalDeleteStepCount >= 3) {
                window.executeSecureDelete();
            }
        };
    }
    
    document.getElementById('secureDeleteTitle').textContent = bTitle || 'هذه المساحة';
    const msg = document.getElementById('secureDeleteMsg');
    msg.textContent = 'يتطلب الفحص الأمني 3 نقرات يدوية بالماوس لمنع الحذف بالخطأ من لوحة المفاتيح.';
    msg.style.color = '#c53030';
    
    const btn = document.getElementById('secureDeleteBtn');
    btn.style.background = '#ef4444';
    btn.textContent = 'انقر هنا 3 مرات بالماوس للحذف';
    
    dm.classList.add('active');
};

window.executeSecureDelete = function() {
    const targetBoard = boards.find(bd => bd.id === window.globalDeleteTargetId);
    boards = boards.filter(bd => bd.id !== window.globalDeleteTargetId);
    
    if (activeBoardId === window.globalDeleteTargetId) {
        const nextBoard = boards.find(b => targetBoard && b.type === targetBoard.type) || boards[0];
        activeBoardId = nextBoard ? nextBoard.id : null;
    }
    saveState();
    
    const dm = document.getElementById('secureDeleteModal');
    if (dm) dm.classList.remove('active');
    
    const cm = document.getElementById('switchBoardModal');
    if (cm) cm.classList.remove('active');
    
    if (typeof render === 'function') render();
    if (typeof showToast === 'function') showToast("تم مسح المساحة بالكامل بنجاح.");
};

const switchBoardModal = document.getElementById('switchBoardModal');
const boardListMenu = document.getElementById('boardListMenu');
const openSwitchBoardsBtn = document.getElementById('openSwitchBoardsBtn');
const closeSwitchBoardModal = document.getElementById('closeSwitchBoardModal');

const addBoardModal = document.getElementById('addBoardModal');
const closeAddBoardModal = document.getElementById('closeAddBoardModal');
const newBoardTitle = document.getElementById('newBoardTitle');
const confirmAddBoardBtn = document.getElementById('confirmAddBoardBtn');
const openAddTimerBoardBtn = document.getElementById('openAddTimerBoardBtn');
const openAddKanbanBoardBtn = document.getElementById('openAddKanbanBoardBtn');
const openAddSocialBoardBtn = document.getElementById('openAddSocialBoardBtn');
let pendingNewBoardType = 'timer';

let activeExternalLinkListId = null;
const setExternalLinkModal = document.getElementById('setExternalLinkModal');
const closeExternalLinkModal = document.getElementById('closeExternalLinkModal');
const externalLinkInput = document.getElementById('externalLinkInput');
const saveExternalLinkBtn = document.getElementById('saveExternalLinkBtn');

const addCardModal = document.getElementById('addCardModal');
const closeAddModal = document.getElementById('closeAddModal');
const confirmAddBtn = document.getElementById('confirmAddBtn');
const newCardTitle = document.getElementById('newCardTitle');
const newCardDays = document.getElementById('newCardDays');
const newCardHours = document.getElementById('newCardHours');
const newCardMins = document.getElementById('newCardMins');

const timerModal = document.getElementById('modal');
const closeTimerModal = document.getElementById('closeModal');
const modalTitle = document.getElementById('modalTitle');
const saveTimerBtn = document.getElementById('saveTimerBtn');
const removeTimerBtn = document.getElementById('removeTimerBtn');
const deleteCardBtn = document.getElementById('deleteCardBtn');
const timerInputsSection = document.getElementById('timerInputsSection');

const inputDays = document.getElementById('inputDays');
const inputHours = document.getElementById('inputHours');
const inputMins = document.getElementById('inputMins');

[inputDays, inputHours, inputMins, newCardDays, newCardHours, newCardMins].forEach(input => {
    if (!input) return;
    if(input) input.addEventListener('focus', function() { if (this.value === '0') this.value = ''; });
    if(input) input.addEventListener('blur', function() { if (this.value === '') this.value = '0'; });
    input.addEventListener('input', function() {
        if (this.value.length > 1 && this.value.startsWith('0')) {
            this.value = parseInt(this.value, 10);
        }
    });
});

const toast = document.getElementById('toast');
const toggleNavPosBtn = document.getElementById('toggleNavPosBtn');
const topNavBar = document.querySelector('.top-nav-bar');

const trelloCardDetailsModal = document.getElementById('trelloCardDetailsModal');
const closeTrelloCardDetailsModalBtn = document.getElementById('closeTrelloCardDetailsModalBtn');
const trelloHistoryDisplayArea = document.getElementById('trelloHistoryDisplayArea');

if (closeTrelloCardDetailsModalBtn) {
    if(closeTrelloCardDetailsModalBtn) closeTrelloCardDetailsModalBtn.onclick = () => trelloCardDetailsModal.classList.remove('active');
}

// Trello Globals
let trelloKey = localStorage.getItem('trelloKey') || '';
let trelloToken = localStorage.getItem('trelloToken') || '';

// Trello Auth Modals & Logic
const trelloSettingsModal = document.getElementById('trelloSettingsModal');
const closeTrelloSettingsModal = document.getElementById('closeTrelloSettingsModal');
const trelloApiKeyInput = document.getElementById('trelloApiKey');
const trelloTokenInput = document.getElementById('trelloToken');
const fetchTrelloBoardsBtn = document.getElementById('fetchTrelloBoardsBtn');
const trelloBoardSelectGroup = document.getElementById('trelloBoardSelectGroup');
const trelloBoardSelect = document.getElementById('trelloBoardSelect');
const saveTrelloSettingsBtn = document.getElementById('saveTrelloSettingsBtn');

if (closeTrelloSettingsModal) {
    if(closeTrelloSettingsModal) closeTrelloSettingsModal.onclick = () => trelloSettingsModal.classList.remove('active');
}

function openTrelloSettingsModal() {
    trelloApiKeyInput.value = localStorage.getItem('trelloKey') || '';
    trelloTokenInput.value = localStorage.getItem('trelloToken') || '';
    
    trelloBoardSelectGroup.style.display = 'none';
    trelloBoardSelect.innerHTML = '';
    
    trelloSettingsModal.classList.add('active');
}

if (fetchTrelloBoardsBtn) {
    if(fetchTrelloBoardsBtn) fetchTrelloBoardsBtn.onclick = async () => {
        const key = trelloApiKeyInput.value.trim();
        const token = trelloTokenInput.value.trim();
        if(!key || !token) {
            showToast("Enter both Key and Token first");
            return;
        }
        
        const btnText = fetchTrelloBoardsBtn.textContent;
        fetchTrelloBoardsBtn.textContent = "Fetching...";
        
        try {
            const res = await fetch(`https://api.trello.com/1/members/me/boards?fields=name,url&key=${key}&token=${token}`);
            if(!res.ok) throw new Error("Invalid credentials");
            const fetchedBoards = await res.json();
            
            trelloBoardSelect.innerHTML = '<option value="">-- Choose a Board to Link --</option>';
            fetchedBoards.forEach(b => {
                const opt = document.createElement('option');
                opt.value = b.id;
                opt.textContent = b.name;
                const curBoard = boards.find(b2 => b2.id === activeBoardId);
                if(curBoard && curBoard.trelloBoardId === b.id) opt.selected = true;
                trelloBoardSelect.appendChild(opt);
            });
            
            trelloBoardSelectGroup.style.display = 'block';
        } catch (err) {
            showToast("Failed to connect to Trello API");
        } finally {
            fetchTrelloBoardsBtn.textContent = btnText;
        }
    };
}

window.handleToggleReorder = function(e, listId, edge, targetType) {
    const transferTypeObj = Array.from(e.dataTransfer.types).find(t => t.startsWith('application/x-transfer-'));
    if (!transferTypeObj) return;
    
    e.preventDefault();
    e.stopPropagation();
    
    let sourceTrackerRaw = transferTypeObj.replace('application/x-transfer-', '');
    const map = { 'ch': 'clientHappiness', 'ms': 'moneySmelling', 'nc': 'newClients', 'pd': 'pipedrive', 'trello': 'trello', 'trello-speech': 'trelloSpeech', 'trello3': 'trello3', 'ads': 'ads' };
    const sourceTracker = map[sourceTrackerRaw];
    
    if (!sourceTracker || sourceTracker === targetType) return;
    
    const activeBoard = boards && typeof activeBoardId !== 'undefined' ? boards.find(b => b.id === activeBoardId) : null;
    if (!activeBoard) return;
    
    const list = activeBoard.lists.find(l => l.id === listId);
    if (!list) return;
    
    list.edgeOrder = list.edgeOrder || {};
    let curOrder = list.edgeOrder[edge] || ['clientHappiness', 'moneySmelling', 'newClients', 'pipedrive', 'trello', 'trello3', 'trelloSpeech', 'ads', 'ads2'];
    
    const oldIdx = curOrder.indexOf(sourceTracker);
    const newIdx = curOrder.indexOf(targetType);
    
    if (oldIdx !== -1) curOrder.splice(oldIdx, 1);
    if (newIdx !== -1) {
        curOrder.splice(newIdx, 0, sourceTracker);
    } else {
        curOrder.push(sourceTracker);
    }
    
    list.edgeOrder[edge] = curOrder;
    if (typeof saveState === 'function') saveState();
    if (typeof render === 'function') render();
};

window.openTrelloCardDetailsModal = async function(cardId, listId) {
    if (!trelloKey || !trelloToken) {
        showToast("Please set up your Trello API credentials first!");
        const trelloSettingsModal = document.getElementById('trelloSettingsModal');
        if (trelloSettingsModal) trelloSettingsModal.classList.add('active');
        return;
    }
    const activeBoard = boards.find(b => b.id === activeBoardId);
    if (!activeBoard) return;
    
    const titleInput = document.getElementById('trelloCardTitleInput');
    const descInput = document.getElementById('trelloCardDescInput');
    const saveBtn = document.getElementById('trelloCardSaveBtn');
    const statusMsg = document.getElementById('trelloCardSaveStatus');
    const historySection = document.getElementById('trelloHistorySection');
    const historyArea = document.getElementById('trelloHistoryDisplayArea');
    
    const adsMetricsSection = document.getElementById('adsMetricsSection');
    const adsMetricSpend = document.getElementById('adsMetricSpend');
    const adsMetricRoas = document.getElementById('adsMetricRoas');
    const adsMetricCpa = document.getElementById('adsMetricCpa');
    const adsMetricConversions = document.getElementById('adsMetricConversions');
    const adsMetricStatus = document.getElementById('adsMetricStatus');
    const adsMetricPlatform = document.getElementById('adsMetricPlatform');
    
    titleInput.value = '';
    titleInput.placeholder = 'Loading title...';
    titleInput.disabled = true;
    
    descInput.value = '';
    descInput.placeholder = 'Loading description...';
    descInput.disabled = true;
    
    saveBtn.disabled = true;
    saveBtn.style.opacity = '0.5';
    statusMsg.style.opacity = '0';
    
    const targetLocalCard = activeBoard.lists.flatMap(l => l.cards).find(c => c.id === cardId);
    const targetLocalList = activeBoard.lists.find(l => l.id === listId);
    const isAdsTracker = targetLocalList && (targetLocalList.trackerType === 'ads' || targetLocalList.trackerType === 'ads2');
    
    if (adsMetricsSection) {
        if (isAdsTracker) {
            adsMetricsSection.style.display = 'block';
            const m = targetLocalCard && targetLocalCard.adsMetrics ? targetLocalCard.adsMetrics : {};
            if (adsMetricSpend) adsMetricSpend.value = m.spend !== undefined ? m.spend : '';
            if (adsMetricRoas) adsMetricRoas.value = m.roas !== undefined ? m.roas : '';
            if (adsMetricCpa) adsMetricCpa.value = m.cpa !== undefined ? m.cpa : '';
            if (adsMetricConversions) adsMetricConversions.value = m.conversions !== undefined ? m.conversions : '';
            if (adsMetricStatus) adsMetricStatus.value = m.status || '';
            if (adsMetricPlatform) adsMetricPlatform.value = m.platform || '';
            
            const saveAdsMetrics = () => {
                const liveCard = activeBoard.lists.flatMap(l => l.cards).find(c => c.id === cardId);
                if (liveCard) {
                    liveCard.adsMetrics = {
                        spend: adsMetricSpend && adsMetricSpend.value !== '' ? parseFloat(adsMetricSpend.value) : undefined,
                        roas: adsMetricRoas && adsMetricRoas.value !== '' ? parseFloat(adsMetricRoas.value) : undefined,
                        cpa: adsMetricCpa && adsMetricCpa.value !== '' ? parseFloat(adsMetricCpa.value) : undefined,
                        conversions: adsMetricConversions && adsMetricConversions.value !== '' ? parseInt(adsMetricConversions.value, 10) : undefined,
                        status: adsMetricStatus ? adsMetricStatus.value : '',
                        platform: adsMetricPlatform ? adsMetricPlatform.value : ''
                    };
                    saveState();
                    if (typeof render === 'function') render();
                }
            };

            if (adsMetricSpend) adsMetricSpend.oninput = saveAdsMetrics;
            if (adsMetricRoas) adsMetricRoas.oninput = saveAdsMetrics;
            if (adsMetricCpa) adsMetricCpa.oninput = saveAdsMetrics;
            if (adsMetricConversions) adsMetricConversions.oninput = saveAdsMetrics;
            if (adsMetricStatus) adsMetricStatus.onchange = saveAdsMetrics;
            if (adsMetricPlatform) adsMetricPlatform.onchange = saveAdsMetrics;

        } else {
            adsMetricsSection.style.display = 'none';
        }
    }
    
    const deleteBtn = document.getElementById('trelloCardDeleteBtn');
    if (deleteBtn) {
        deleteBtn.textContent = 'Delete Task from Trello';
        deleteBtn.disabled = false;
    }
    
    const btnRed = document.getElementById('trelloActionColorRedBtn');
    const btnGreen = document.getElementById('trelloActionColorGreenBtn');
    const btnYellow = document.getElementById('trelloActionColorYellowBtn');
    const btnOrange = document.getElementById('trelloActionColorOrangeBtn');
    const btnClear = document.getElementById('trelloActionColorClearBtn');
    
    if (btnRed) {
        if(btnRed) btnRed.onclick = () => { 
            const liveCard = activeBoard.lists.flatMap(l => l.cards).find(c => c.id === cardId);
            if(liveCard) { liveCard.color = 'red'; saveState(); render(); showToast("Card marked as Hot"); }
        };
    }
    if (btnGreen) {
        if(btnGreen) btnGreen.onclick = () => { 
            const liveCard = activeBoard.lists.flatMap(l => l.cards).find(c => c.id === cardId);
            if(liveCard) { liveCard.color = 'green'; saveState(); render(); showToast("Card marked as Ready"); }
        };
    }
    if (btnYellow) {
        if(btnYellow) btnYellow.onclick = () => { 
            const liveCard = activeBoard.lists.flatMap(l => l.cards).find(c => c.id === cardId);
            if(liveCard) { liveCard.color = 'yellow'; saveState(); render(); showToast("Card marked as Neutral"); }
        };
    }
    if (btnOrange) {
        if(btnOrange) btnOrange.onclick = () => { 
            const liveCard = activeBoard.lists.flatMap(l => l.cards).find(c => c.id === cardId);
            if(liveCard) { liveCard.color = 'orange'; saveState(); render(); showToast("Card marked as Sad"); }
        };
    }
    if (btnClear) {
        if(btnClear) btnClear.onclick = () => { 
            const liveCard = activeBoard.lists.flatMap(l => l.cards).find(c => c.id === cardId);
            if(liveCard) { delete liveCard.color; saveState(); render(); showToast("Card color cleared"); }
        };
    }
    
    const record = activeBoard.telemetry ? activeBoard.telemetry[cardId] : null;
    
    if (record) {
        historySection.style.display = 'block';
        const currentList = activeBoard.lists.find(l => l.id === listId);
        
        let combinedHistory = record.history ? [...record.history] : [];
        let currentListName = "Unknown List";
        if (currentList) {
            currentListName = currentList.title;
        } else {
            const foundMapped = activeBoard.lists.find(l => l.trelloListId === record.listId);
            if (foundMapped) currentListName = foundMapped.title;
        }
        
        const currentDurationMs = Date.now() - record.startTime;
        combinedHistory.push({
            listId: record.listId,
            listName: currentListName,
            durationMs: currentDurationMs,
            isActive: true
        });
        
        combinedHistory.forEach(h => {
            if (h.listId) {
                const mappedList = activeBoard.lists.find(l => l.trelloListId === h.listId);
                if (mappedList) {
                    h.listName = mappedList.title;
                }
            }
        });
        
        const aggregates = {};
        combinedHistory.forEach(h => {
            if (!aggregates[h.listName]) aggregates[h.listName] = 0;
            aggregates[h.listName] += h.durationMs;
        });
        
        let html = `<div style="font-weight: 700; font-size: 11px; text-transform: uppercase; letter-spacing: 0.8px; color: var(--secondary-text); margin-bottom: 12px; border-bottom: 2px solid #f4f5f7; padding-bottom: 8px;">Aggregate Total Time</div>`;
        html += `<div style="display: flex; flex-direction: column; gap: 8px; margin-bottom: 32px;">`;
        
        const sortedAggregates = Object.keys(aggregates).map(listName => {
            return { listName, totalMs: aggregates[listName] };
        }).sort((a, b) => b.totalMs - a.totalMs);

        sortedAggregates.forEach((item, index) => {
            const listName = item.listName;
            const totalMs = item.totalMs;

            const totalSecs = Math.floor(totalMs / 1000);
            const m = Math.floor(totalSecs / 60);
            const h = Math.floor(m / 60);
            const d = Math.floor(h / 24);
            
            let timeStr = '';
            if (d > 0) timeStr += `${d}d `;
            if (h > 0 || d > 0) timeStr += `${h % 24}h `;
            timeStr += `${m % 60}m`;
            if (d === 0 && h === 0 && m === 0) timeStr = '< 1m';
            
            const cardHtml = `
                <div style="background: white; border: 1px solid #dfe1e6; border-radius: 8px; padding: 12px 14px; box-shadow: 0 1px 2px rgba(0,0,0,0.04); display: flex; flex-direction: column; gap: 4px;">
                    <div style="font-size: 12px; color: var(--secondary-text); font-weight: 500;">${listName}</div>
                    <div style="font-size: 16px; font-weight: 700; color: #0c66e4;">${timeStr}</div>
                </div>
            `;

            if (index < 3) {
                html += cardHtml;
            } else if (index === 3) {
                html += `<div id="extra-aggregates" style="display: none; flex-direction: column; gap: 8px;">`;
                html += cardHtml;
            } else {
                html += cardHtml;
            }
        });

        if (sortedAggregates.length > 3) {
            html += `</div>`;
            html += `<button onclick="document.getElementById('extra-aggregates').style.display='flex'; this.style.display='none';" style="margin-top: 4px; padding: 8px; border: 1px solid #dfe1e6; border-radius: 6px; background: #fafbfc; cursor: pointer; font-weight: 600; font-size: 12px; color: #0c66e4; transition: background 0.2s; width: 100%;" onmouseover="this.style.background='#f4f5f7'" onmouseout="this.style.background='#fafbfc'">Show more</button>`;
        }
        
        html += `</div>`;
        
        html += `<div style="font-weight: 700; font-size: 11px; text-transform: uppercase; letter-spacing: 0.8px; color: var(--secondary-text); margin-bottom: 16px; border-bottom: 2px solid #f4f5f7; padding-bottom: 8px;">Chronological Timeline Path</div>`;
        html += `<div style="position: relative; padding-left: 14px; margin-top: 20px;">`;
        html += `<div style="position: absolute; left: 19px; top: 10px; bottom: 20px; width: 2px; background: #dfe1e6;"></div>`;
        
        combinedHistory.slice().reverse().forEach((h, idx) => {
            const isLast = idx === combinedHistory.length - 1;
            const totalSecs = Math.floor(h.durationMs / 1000);
            const m = Math.floor(totalSecs / 60);
            const hr = Math.floor(m / 60);
            const d = Math.floor(hr / 24);
            
            let timeStr = '';
            if (d > 0) timeStr += `${d}d `;
            if (hr > 0 || d > 0) timeStr += `${hr % 24}h `;
            timeStr += `${m % 60}m`;
            if (d === 0 && hr === 0 && m === 0) timeStr = '< 1m';
            
            const dotColor = h.isActive ? '#0c66e4' : '#8590a2';
            const textColor = h.isActive ? 'var(--text-color)' : 'var(--secondary-text)';
            
            html += `
                <div style="position: relative; padding-left: 32px; margin-bottom: ${isLast ? '0' : '28px'};">
                    <div style="position: absolute; left: -1px; top: 4px; width: 12px; height: 12px; border-radius: 50%; background: ${dotColor}; box-shadow: 0 0 0 4px white, 0 0 0 5px rgba(0,0,0,0.06);"></div>
                    <div style="font-size: 15px; font-weight: 600; color: ${textColor}; margin-bottom: 6px;">${h.listName}</div>
                    <div style="display: inline-flex; align-items: center; background: ${h.isActive ? 'rgba(12,102,228,0.08)' : '#f4f5f7'}; color: ${h.isActive ? '#0c66e4' : '#44546f'}; padding: 4px 10px; border-radius: 6px; font-size: 12px; font-weight: 600;">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right: 6px;"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                        ${timeStr} ${h.isActive ? '<span style="margin-left:6px;">• Active Now</span>' : ''}
                    </div>
                </div>
            `;
        });
        
        html += `</div>`;
        historyArea.innerHTML = html;
        
    } else {
        historySection.style.display = 'none';
        historyArea.innerHTML = '';
    }
    
    trelloCardDetailsModal.classList.add('active');
    
    try {
        if (targetLocalCard && targetLocalCard.isTrelloDeleted) {
            titleInput.value = targetLocalCard.title || 'Completed Task';
            descInput.value = targetLocalCard.desc || 'This card was completed and removed from Trello.';
            titleInput.disabled = true;
            descInput.disabled = true;
            saveBtn.disabled = true;
            saveBtn.style.opacity = '0.5';
            
            const previewArea = document.getElementById('trelloCardDescPreviewArea');
            if (previewArea) previewArea.innerHTML = '';
            
            const deleteBtn = document.getElementById('trelloCardDeleteBtn');
            if (deleteBtn) deleteBtn.style.display = 'none';

            const deletedActions = document.getElementById('trelloCardDeletedActions');
            if (deletedActions) deletedActions.style.display = 'flex';

            const localRemoveBtn = document.getElementById('trelloCardLocalRemoveBtn');
            if (localRemoveBtn) {
                localRemoveBtn.onclick = () => {
                    activeBoard.lists.forEach(l => {
                        l.cards = l.cards.filter(c => c.id !== cardId);
                    });
                    saveState();
                    render();
                    trelloCardDetailsModal.classList.remove('active');
                    showToast("Card removed locally.");
                };
            }

            const reactivateBtn = document.getElementById('trelloCardReactivateBtn');
            if (reactivateBtn) {
                reactivateBtn.onclick = async () => {
                    reactivateBtn.textContent = 'Reactivating...';
                    reactivateBtn.disabled = true;
                    try {
                        const targetListId = targetLocalCard.trelloListId || targetLocalCard.trelloTasksListId || targetLocalList.trelloListId || targetLocalList.trelloTasksListId || targetLocalList.trelloTasks2ListId;
                        if (!targetListId) throw new Error("Could not determine Trello list ID.");

                        const formData = new URLSearchParams();
                        formData.append('key', trelloKey);
                        formData.append('token', trelloToken);
                        formData.append('name', targetLocalCard.title || 'Completed Task');
                        formData.append('desc', targetLocalCard.desc || '');
                        formData.append('idList', targetListId);

                        const res = await fetch(`https://api.trello.com/1/cards`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                            body: formData
                        });
                        
                        if (!res.ok) throw new Error(`Failed to create card in Trello (${res.status})`);
                        
                        const newCard = await res.json();
                        
                        activeBoard.lists.forEach(l => {
                            const cIndex = l.cards.findIndex(c => c.id === cardId);
                            if (cIndex !== -1) {
                                l.cards[cIndex].id = newCard.id;
                                l.cards[cIndex].isTrelloDeleted = false;
                            }
                        });
                        
                        saveState();
                        render();
                        trelloCardDetailsModal.classList.remove('active');
                        showToast("Card reactivated in Trello!");
                        reactivateBtn.textContent = 'Reactivate it';
                        reactivateBtn.disabled = false;
                    } catch (err) {
                        showToast("Failed to reactivate card: " + err.message);
                        reactivateBtn.textContent = 'Reactivate it';
                        reactivateBtn.disabled = false;
                    }
                };
            }
            return;
        }

        const deletedActions = document.getElementById('trelloCardDeletedActions');
        if (deletedActions) deletedActions.style.display = 'none';

        const res = await fetch(`https://api.trello.com/1/cards/${cardId}?fields=name,desc&key=${trelloKey}&token=${trelloToken}`);
        if (!res.ok) throw new Error("Failed to fetch card details");
        const cardData = await res.json();
        
        titleInput.value = cardData.name;
        descInput.value = cardData.desc || '';
        
        titleInput.disabled = false;
        descInput.disabled = false;
        saveBtn.disabled = false;
        saveBtn.style.opacity = '1';
        
        const previewArea = document.getElementById('trelloCardDescPreviewArea');
        const renderImagePreviews = () => {
            if (!previewArea) return;
            const val = descInput.value || '';
            const regex = /!\[.*?\]\((https?:\/\/[^\s)]+)\)/g;
            let match;
            const images = [];
            while ((match = regex.exec(val)) !== null) {
                images.push(match[1]);
            }
            
            if (images.length === 0) {
                previewArea.innerHTML = '';
                return;
            }
            
            const trKey = localStorage.getItem('trelloKey');
            const trToken = localStorage.getItem('trelloToken');
            
            let html = '<label style="font-size: 11px; font-weight: 700; color: var(--secondary-color); margin-bottom: 4px; display: block; text-transform: uppercase;">Image Previews</label>';
            html += '<div style="display:flex; flex-direction:column; gap:8px;">';
            images.forEach(url => {
                const authenticatedUrl = url.includes('?') ? `${url}&key=${trKey}&token=${trToken}` : `${url}?key=${trKey}&token=${trToken}`;
                html += `<img src="${authenticatedUrl}" style="width: 100%; border-radius: 6px; border: 1px solid #dfe1e6; box-shadow: 0 1px 2px rgba(0,0,0,0.05);" />`;
            });
            html += '</div>';
            previewArea.innerHTML = html;
        };
        
        descInput.oninput = renderImagePreviews;
        renderImagePreviews();
        
        const handleImageUpload = async (file) => {
            if (!file || !file.type.startsWith('image/')) return;
            
            const cursor = descInput.selectionStart || descInput.value.length;
            const uploadingText = `\n![Uploading ${file.name}...]()\n`;
            const oldVal = descInput.value;
            descInput.value = oldVal.slice(0, cursor) + uploadingText + oldVal.slice(cursor);
            renderImagePreviews();
            
            try {
                const formData = new FormData();
                formData.append('key', trelloKey);
                formData.append('token', trelloToken);
                formData.append('file', file);
                formData.append('name', file.name);
                
                const uploadRes = await fetch(`https://api.trello.com/1/cards/${cardId}/attachments`, {
                    method: 'POST',
                    body: formData
                });
                
                if (!uploadRes.ok) throw new Error('Upload failed');
                const data = await uploadRes.json();
                
                descInput.value = descInput.value.replace(uploadingText, `\n![${file.name}](${data.url})\n`);
                renderImagePreviews();
                showToast("Image attached to Trello!");
            } catch (e) {
                console.error("Trello Image Upload Error", e);
                showToast("Failed to upload image. File might be too large.");
                descInput.value = descInput.value.replace(uploadingText, '');
                renderImagePreviews();
            }
        };

        descInput.onpaste = (e) => {
            if (e.clipboardData && e.clipboardData.files && e.clipboardData.files.length > 0) {
                e.preventDefault();
                handleImageUpload(e.clipboardData.files[0]);
            }
        };
        
        descInput.ondragover = (e) => {
            e.preventDefault();
            descInput.style.backgroundColor = 'rgba(12,102,228,0.05)';
        };
        
        descInput.ondragleave = (e) => {
            e.preventDefault();
            descInput.style.backgroundColor = '';
        };
        
        descInput.ondrop = (e) => {
            e.preventDefault();
            descInput.style.backgroundColor = '';
            if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                handleImageUpload(e.dataTransfer.files[0]);
            }
        };
        
        if(saveBtn) saveBtn.onclick = async () => {
            saveBtn.textContent = 'Saving...';
            saveBtn.disabled = true;
            statusMsg.style.opacity = '0';
            
            try {
                const putRes = await fetch(`https://api.trello.com/1/cards/${cardId}?key=${trelloKey}&token=${trelloToken}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        name: titleInput.value.trim(),
                        desc: descInput.value.trim()
                    })
                });
                
                if (!putRes.ok) throw new Error("Failed to update Trello");
                
                statusMsg.style.opacity = '1';
                
                const allLists = activeBoard.lists;
                allLists.forEach(l => {
                    const cMatch = l.cards.find(c => c.id === cardId);
                    if (cMatch) {
                        cMatch.title = titleInput.value.trim();
                    }
                });
                
                saveState();
                render();
                
                setTimeout(() => {
                    trelloCardDetailsModal.classList.remove('active');
                }, 1000);
            } catch (err) {
                showToast("Failed to save changes to Trello");
            } finally {
                saveBtn.textContent = 'Save to Trello';
                saveBtn.disabled = false;
            }
        };
        
        const deleteBtn = document.getElementById('trelloCardDeleteBtn');
        if (deleteBtn) {
            deleteBtn.style.display = 'block';
            deleteBtn.textContent = 'Delete Card from Trello';
            if(deleteBtn) deleteBtn.onclick = async () => {
                if (!confirm("Are you sure you want to permanently delete this card from Trello?")) return;
                
                const originalText = deleteBtn.textContent;
                deleteBtn.textContent = 'Deleting...';
                deleteBtn.disabled = true;
                
                try {
                    const delRes = await fetch(`https://api.trello.com/1/cards/${cardId}?key=${trelloKey}&token=${trelloToken}`, {
                        method: 'DELETE'
                    });
                    
                    window.isMetricsFadingIn = true;
                    saveState();
                    
                    if (!delRes.ok) throw new Error("Failed to delete from Trello");
                    
                    activeBoard.lists.forEach(l => {
                        l.cards = l.cards.filter(c => c.id !== cardId);
                    });
                    
                    saveState();
                    render();
                    
                    trelloCardDetailsModal.classList.remove('active');
                } catch (err) {
                    showToast("Failed to delete task from Trello");
                    deleteBtn.textContent = originalText;
                    deleteBtn.disabled = false;
                }
            };
        }
        

    } catch (err) {
        showToast("Error loading Trello card details");
        trelloCardDetailsModal.classList.remove('active');
    }
};

if (saveTrelloSettingsBtn) {
    if(saveTrelloSettingsBtn) saveTrelloSettingsBtn.onclick = () => {
        const key = trelloApiKeyInput.value.trim();
        const token = trelloTokenInput.value.trim();
        localStorage.setItem('trelloKey', key);
        localStorage.setItem('trelloToken', token);
        
        trelloKey = key;
        trelloToken = token;
        saveState(); // Sync credentials to cloud
        
        const curBoard = boards.find(b => b.id === activeBoardId);
        if (curBoard) {
            const selectedBoardId = trelloBoardSelect.value;
            if (selectedBoardId) {
                curBoard.trelloBoardId = selectedBoardId;
                curBoard.trelloBoardName = trelloBoardSelect.options[trelloBoardSelect.selectedIndex].text;
                showToast(`Linked to Trello!`);
            } else {
                curBoard.trelloBoardId = null;
                showToast("Saved Credentials");
            }
            saveState();
            render(); 
        }
        
        trelloSettingsModal.classList.remove('active');
    };
}

// Pipedrive Globals
let pipedriveDomain = localStorage.getItem('pipedriveDomain') || '';
let pipedriveToken = localStorage.getItem('pipedriveToken') || '';

const pipedriveSettingsModal = document.getElementById('pipedriveSettingsModal');
const closePipedriveSettingsModal = document.getElementById('closePipedriveSettingsModal');

// ==============================================================
// Global Optimization: Prevent native pinch-zoom lag in apps
// On Mac trackpads, pinch-zoom triggers wheel events with ctrlKey.
// Natively zooming a heavy grid causes paint freezing.
// ==============================================================
if(document) document.addEventListener('wheel', (e) => {
    if ((e.ctrlKey || e.metaKey) && document.querySelector('.social-scheduler-view')) {
        e.preventDefault();
    }
}, { passive: false });

// Social Media Scheduler Modals
const createPostModal = document.getElementById('createPostModal');
window.currentEditingSocialPostId = null;

window.smEscapeHTML = function(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};


window.showCustomConfirm = function(title, message, confirmText, cancelText, onConfirm) {
    const overlay = document.createElement('div');
    overlay.style.position = 'fixed';
    overlay.style.top = '0';
    overlay.style.left = '0';
    overlay.style.width = '100vw';
    overlay.style.height = '100vh';
    overlay.style.backgroundColor = 'rgba(15, 23, 42, 0.4)';
    overlay.style.backdropFilter = 'blur(4px)';
    overlay.style.WebkitBackdropFilter = 'blur(4px)';
    overlay.style.zIndex = '999999';
    overlay.style.display = 'flex';
    overlay.style.alignItems = 'center';
    overlay.style.justifyContent = 'center';
    overlay.style.opacity = '0';
    overlay.style.transition = 'opacity 0.2s ease-out';
    overlay.style.direction = 'rtl';

    const modal = document.createElement('div');
    modal.style.background = '#ffffff';
    modal.style.borderRadius = '20px';
    modal.style.padding = '24px';
    modal.style.width = '90%';
    modal.style.maxWidth = '340px';
    modal.style.boxShadow = '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)';
    modal.style.transform = 'scale(0.95) translateY(10px)';
    modal.style.transition = 'all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275)';

    modal.innerHTML = `
        <div style="display: flex; align-items: center; justify-content: center; width: 48px; height: 48px; border-radius: 50%; background: #fee2e2; color: #ef4444; margin: 0 auto 16px;">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"></path><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"></path></svg>
        </div>
        <h3 style="margin: 0 0 8px; font-size: 18px; font-weight: 800; color: #0f172a; text-align: center;">${title}</h3>
        <p style="margin: 0 0 24px; font-size: 14px; color: #64748b; text-align: center; line-height: 1.6; font-weight: 500;">${message}</p>
        <div style="display: flex; gap: 12px;">
            <button id="sm-confirm-btn" style="flex: 1; padding: 10px; border: none; border-radius: 10px; background: #ef4444; color: white; font-size: 14px; font-weight: 700; cursor: pointer; transition: background 0.2s;" onmouseover="this.style.background='#dc2626'" onmouseout="this.style.background='#ef4444'">${confirmText}</button>
            <button id="sm-cancel-btn" style="flex: 1; padding: 10px; border: 2px solid #e2e8f0; border-radius: 10px; background: transparent; color: #475569; font-size: 14px; font-weight: 700; cursor: pointer; transition: all 0.2s;" onmouseover="this.style.background='#f1f5f9'; this.style.borderColor='#cbd5e1';" onmouseout="this.style.background='transparent'; this.style.borderColor='#e2e8f0';">${cancelText}</button>
        </div>
    `;

    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    requestAnimationFrame(() => {
        overlay.style.opacity = '1';
        modal.style.transform = 'scale(1) translateY(0)';
    });

    const close = () => {
        overlay.style.opacity = '0';
        modal.style.transform = 'scale(0.95) translateY(10px)';
        setTimeout(() => overlay.remove(), 300);
    };

    modal.querySelector('#sm-confirm-btn').onclick = () => {
        close();
        if (onConfirm) onConfirm();
    };

    modal.querySelector('#sm-cancel-btn').onclick = close;
    if(overlay) overlay.onclick = (e) => {
        if (e.target === overlay) close();
    };
};

window.hideSpecialEvent = function(e, eventId) {
    e.stopPropagation();
    const eventEl = e.currentTarget.closest('[data-special-event="true"]');
    
    const boardKey = `hiddenSocialEvents_${activeBoardId || 'default'}`;
    let hidden = JSON.parse(localStorage.getItem(boardKey) || '[]');
    if (!hidden.includes(eventId)) {
        hidden.push(eventId);
        localStorage.setItem(boardKey, JSON.stringify(hidden));
    }
    if (eventEl) {
        eventEl.style.transition = 'all 0.3s ease';
        eventEl.style.opacity = '0';
        eventEl.style.transform = 'scale(0.8)';
        setTimeout(() => eventEl.remove(), 300);
    }
};

window.eventCategoryMap = {
    'عالمي': { bg: '#fff7ed', text: '#d97706', dot: '#f59e0b' },
    'اجتماعي': { bg: '#eff6ff', text: '#2563eb', dot: '#3b82f6' },
    'ثقافي': { bg: '#fdf2f8', text: '#db2777', dot: '#ec4899' },
    'صحي': { bg: '#ecfdf5', text: '#059669', dot: '#10b981' },
    'رياضي': { bg: '#fef2f2', text: '#dc2626', dot: '#ef4444' },
    'بيئي': { bg: '#eef2ff', text: '#4f46e5', dot: '#6366f1' },
    'تجاري': { bg: '#fdf4ff', text: '#c026d3', dot: '#d946ef' },
    'تقني': { bg: '#f3e8ff', text: '#9333ea', dot: '#a855f7' },
    'ديني': { bg: '#ede9fe', text: '#6d28d9', dot: '#8b5cf6' }
};

window.specialAwarenessDays = [
    // January (m: 0)
    { m: 0, d: 1, name: "رأس السنة الميلادية", desc: "بداية العام الميلادي الجديد", category: "عالمي" },
    { m: 0, d: 4, name: "اليوم العالمي للغة برايل", desc: "للتوعية بأهمية لغة برايل للمكفوفين", category: "ثقافي" },
    { m: 0, d: 24, name: "اليوم الدولي للتعليم", desc: "الاحتفاء بدور التعليم في تحقيق السلام والتنمية", category: "ثقافي" },
    { m: 0, d: 26, name: "اليوم العالمي للجمارك", desc: "للإشادة بجهود رجال الجمارك حول العالم", category: "عالمي" },
    { m: 0, d: 28, name: "يوم الحد من انبعاثات الكربون", desc: "للتوعية بضرورة حماية البيئة وتقليل التلوث", category: "بيئي" },

    // February (m: 1)
    { m: 1, d: 4, name: "اليوم العالمي للسرطان", desc: "لرفع الوعي العالمي وتوحيد الجهود لمكافحة السرطان", category: "صحي" },
    { m: 1, d: 11, name: "المرأة في ميدان العلوم", desc: "المرأة والفتاة في ميدان العلوم والأبحاث", category: "ثقافي" },
    { m: 1, d: 13, name: "اليوم العالمي للإذاعة", desc: "للاحتفاء بدور الإذاعة المسموعة وإيصال المعلومات", category: "ثقافي" },
    { m: 1, d: 14, name: "عيد الحب", desc: "يوم للتعبير عن الحب والتقدير", category: "اجتماعي" },
    { m: 1, d: 20, name: "يوم العدالة الاجتماعية", desc: "لتعزيز مبادئ العدالة والمساواة في المجتمعات", category: "اجتماعي" },
    { m: 1, d: 21, name: "اليوم الدولي للغة الأم", desc: "للاحتفال بالتنوع اللغوي والثقافي", category: "ثقافي" },

    // March (m: 2)
    { m: 2, d: 1, name: "الدفاع المدني / صفر تمييز", desc: "يوم الدفاع المدني وتصفير التمييز بكافة أشكاله", category: "عالمي" },
    { m: 2, d: 3, name: "يوم الحياة البرية", desc: "للاحتفاء بتنوع النباتات والحيوانات البرية وحمايتها", category: "بيئي" },
    { m: 2, d: 8, name: "يوم المرأة العالمي", desc: "للاحتفال بإنجازات المرأة وحقوقها", category: "اجتماعي" },
    { m: 2, d: 15, name: "حقوق المستهلك", desc: "للتوعية بحقوق المستهلكين وحمايتها", category: "تجاري" },
    { m: 2, d: 20, name: "يوم السعادة العالمي", desc: "للاعتراف بأهمية السعادة والرفاهية", category: "اجتماعي" },
    { m: 2, d: 21, name: "عيد الأم / يوم الشعر", desc: "تكريم للأمهات والاحتفاء بالشعر والشعراء", category: "اجتماعي" },
    { m: 2, d: 22, name: "يوم المياه العالمي", desc: "للفت الانتباه لأهمية المياه العذبة", category: "بيئي" },
    { m: 2, d: 27, name: "يوم المسرح العالمي", desc: "لإبراز أهمية الفنون المسرحية", category: "ثقافي" },

    // April (m: 3)
    { m: 3, d: 1, name: "كذبة أبريل / يوم المرح", desc: "يوم للمقالب والخدع والمرح في العمل", category: "عالمي" },
    { m: 3, d: 2, name: "يوم التوحد / كتاب الطفل", desc: "للتوعية بالتوحد والتشجيع على قراءة كتب الأطفال", category: "صحي" },
    { m: 3, d: 4, name: "يوم المخطوطات العربية", desc: "للاحتفاء بالتراث المخطوط وحفظه", category: "ثقافي" },
    { m: 3, d: 5, name: "اليوم العالمي للضمير", desc: "لترسيخ ثقافة السلام والوعي", category: "عالمي" },
    { m: 3, d: 6, name: "الرياضة للتنمية والسلام", desc: "استخدام الرياضة لتوحيد الشعوب", category: "رياضي" },
    { m: 3, d: 7, name: "يوم الصحة العالمي", desc: "يسلط الضوء على القضايا الصحية العالمية الكبرى", category: "صحي" },
    { m: 3, d: 15, name: "يوم الفن العالمي", desc: "للترويج لتطور الوعي الفني", category: "ثقافي" },
    { m: 3, d: 18, name: "يوم التراث العالمي", desc: "للحفاظ على التراث الإنساني ومواقع التراث", category: "ثقافي" },
    { m: 3, d: 20, name: "اليوم العالمي للغة الصينية", desc: "للاحتفاء باللغة الصينية وتاريخها", category: "ثقافي" },
    { m: 3, d: 21, name: "يوم الإبداع والابتكار", desc: "لتشجيع التفكير الابتكاري وحل المشكلات", category: "عالمي" },
    { m: 3, d: 22, name: "يوم الأرض", desc: "لزيادة الوعي بالقضايا البيئية والكوكبية", category: "بيئي" },
    { m: 3, d: 23, name: "اليوم العالمي للكتاب", desc: "للتشجيع على القراءة وحماية حقوق المؤلفين", category: "ثقافي" },
    { m: 3, d: 23, name: "يوم اللغة الإنجليزية والإسبانية", desc: "اليوم العالمي للغة الإنجليزية والإسبانية", category: "ثقافي" },
    { m: 3, d: 25, name: "اليوم العالمي للملاريا", desc: "للتعريف بجهود مكافحة الملاريا", category: "صحي" },
    { m: 3, d: 26, name: "يوم الملكية الفكرية", desc: "للتوعية بأهمية حماية حقوق الإبداع والابتكار", category: "تجاري" },
    { m: 3, d: 28, name: "السلامة والصحة في العمل", desc: "لزيادة الوعي بالسلامة المهنية", category: "صحي" },
    { m: 3, d: 29, name: "يوم الرقص العالمي", desc: "للاحتفال بفن الرقص", category: "ثقافي" },
    { m: 3, d: 30, name: "يوم موسيقى الجاز", desc: "تسليط الضوء على هذه الموسيقى وتاريخها", category: "ثقافي" },

    // May (m: 4)
    { m: 4, d: 1, name: "يوم العمال العالمي / شهر التوعية بالسيلياك", desc: "احتفال عالمي بالعمال وشهر التوعية بالسيلياك", category: "اجتماعي" },
    { m: 4, d: 3, name: "يوم حرية الصحافة", desc: "لتقييم حالة حرية الصحافة حول العالم", category: "ثقافي" },
    { m: 4, d: 4, name: "يوم الضحك العالمي", desc: "يوم الضحك العالمي", category: "عالمي" },
    { m: 4, d: 5, name: "اليوم العالمي للربو", desc: "اليوم العالمي للربو", category: "صحي" },
    { m: 4, d: 8, name: "يوم الصليب والهلال الأحمر", desc: "لتقدير جهود العاملين في الإغاثة", category: "صحي" },
    { m: 4, d: 12, name: "اليوم العالمي للتمريض", desc: "تقدير وتكريم الكوادر التمريضية", category: "صحي" },
    { m: 4, d: 15, name: "اليوم العالمي للأسر", desc: "اليوم العالمي للأسر", category: "اجتماعي" },
    { m: 4, d: 16, name: "يوم الضوء العالمي", desc: "يوم الضوء العالمي", category: "تقني" },
    { m: 4, d: 17, name: "يوم الاتصالات / اليوم العالمي لارتفاع ضغط الدم", desc: "يوم الاتصالات / اليوم العالمي لارتفاع ضغط الدم", category: "تقني" },
    { m: 4, d: 18, name: "اليوم العالمي للمتاحف", desc: "اليوم العالمي للمتاحف", category: "ثقافي" },
    { m: 4, d: 20, name: "اليوم العالمي للنحل", desc: "للتوعية بأهمية الملقحات", category: "بيئي" },
    { m: 4, d: 21, name: "التنوع الثقافي", desc: "لحوار الحضارات وتقبل الآخر", category: "ثقافي" },
    { m: 4, d: 31, name: "الامتناع عن التدخين", desc: "يوم التوعية بأضرار التبغ", category: "صحي" },

    // June (m: 5)
    { m: 5, d: 1, name: "اليوم العالمي للحليب / اليوم العالمي للوالدين", desc: "لتكريم الآباء والحث على التغذية السليمة", category: "اجتماعي" },
    { m: 5, d: 3, name: "اليوم العالمي للدراجات الهوائية", desc: "للتشجيع على استخدام وسائل نقل صحية", category: "رياضي" },
    { m: 5, d: 5, name: "اليوم العالمي للبيئة", desc: "للتوعية وحماية بيئتنا", category: "بيئي" },
    { m: 5, d: 7, name: "اليوم العالمي لسلامة الأغذية", desc: "لتسليط الضوء على سلامة الغذاء والصحة", category: "صحي" },
    { m: 5, d: 8, name: "اليوم العالمي للمحيطات", desc: "لحماية المسطحات المائية والمحيطات", category: "بيئي" },
    { m: 5, d: 12, name: "اليوم العالمي لمكافحة عمل الأطفال", desc: "لتسليط الضوء على حقوق ومصلحة الأطفال", category: "اجتماعي" },
    { m: 5, d: 14, name: "اليوم العالمي للمتبرعين بالدم", desc: "لشكر المتبرعين بالدم والتوعية بأهمية التبرع", category: "صحي" },
    { m: 5, d: 15, name: "التوعية بشأن إساءة معاملة كبار السن", desc: "لتعزيز بيئة آمنة وراعية لكبار السن", category: "اجتماعي" },
    { m: 5, d: 16, name: "بداية السنة الهجرية 1448هـ", desc: "بداية السنة الهجرية 1448هـ", category: "ديني" },
    { m: 5, d: 17, name: "يوم مكافحة التصحر والجفاف", desc: "للعمل على حماية الأراضي من الجفاف", category: "بيئي" },
    { m: 5, d: 18, name: "يوم فن الطبخ المستدام", desc: "دعم الطبخ المحلي والعادات الغذائية السليمة", category: "ثقافي" },
    { m: 5, d: 18, name: "اليوم العالمي للسوشي", desc: "اليوم العالمي للسوشي والتسويق للمطاعم", category: "تجاري" },
    { m: 5, d: 20, name: "يوم اللاجئ العالمي", desc: "لدعم حقوق اللاجئين وتفهم معاناتهم", category: "اجتماعي" },
    { m: 5, d: 21, name: "يوم الأب / اليوم العالمي للموسيقى / ذكرى مبايعة ولي العهد (ميلادي)", desc: "ذكرى مبايعة ولي العهد ويوم الأب العالمي", category: "اجتماعي" },
    { m: 5, d: 23, name: "يوم الخدمة العامة", desc: "للإشادة بالموظفين ودورهم في الخدمة العامة", category: "عالمي" },
    { m: 5, d: 23, name: "اليوم الأولمبي للجري", desc: "التشجيع على الممارسة والنشاط الرياضي", category: "رياضي" },
    { m: 5, d: 25, name: "يوم البحارة", desc: "لتسليط الضوء على إسهامات البحارة", category: "عالمي" },
    { m: 5, d: 26, name: "يوم مكافحة إساءة استعمال المخدرات", desc: "لمكافحة المخدرات وحماية الشباب", category: "صحي" },
    { m: 5, d: 27, name: "يوم المؤسسات المتناهية الصغر والصغيرة", desc: "لدعم المشاريع التجارية والمؤسسات المتوسطة", category: "تجاري" },
    { m: 5, d: 30, name: "العمل البرلماني", desc: "للاحتفال بالبرلمانات ودورها", category: "عالمي" },

    // July (m: 6)
    { m: 6, d: 11, name: "يوم السكان العالمي", desc: "للاهتمام بقضايا النمو السكاني", category: "عالمي" },
    { m: 6, d: 15, name: "مهارات الشباب", desc: "لتمكين الشباب للعمل", category: "اجتماعي" },
    { m: 6, d: 17, name: "يوم الإيموجي", desc: "للاحتفال بالرموز التعبيرية الرقمية الممتعة", category: "تجاري" },
    { m: 6, d: 18, name: "يوم نيلسون مانديلا", desc: "استذكار لجهود ومبادئ مانديلا", category: "عالمي" },
    { m: 6, d: 20, name: "يوم الشطرنج", desc: "للاحتفاء برياضة الشطرنج الذهنية", category: "ثقافي" },
    { m: 6, d: 28, name: "يوم التهاب الكبد", desc: "للتوعية بهذا المرض والوقاية منه", category: "صحي" },
    { m: 6, d: 30, name: "يوم الصداقة العالمي", desc: "للاحتفال بالصداقة كمبادرة للسلام", category: "اجتماعي" },

    // August (m: 7)
    { m: 7, d: 9, name: "يوم الشعوب الأصلية", desc: "للاحتفاء بثقافات الشعوب المتبقية", category: "ثقافي" },
    { m: 7, d: 12, name: "يوم الشباب الدولي", desc: "للتوعية بقضايا الشباب وتمكينهم", category: "اجتماعي" },
    { m: 7, d: 19, name: "العمل الإنساني / التصوير", desc: "لتقدير العاملين في المجال الإنساني وعالم التصوير", category: "عالمي" },
    { m: 7, d: 29, name: "مكافحة التجارب النووية", desc: "لحظر ووقف التجارب النووية", category: "عالمي" },

    // September (m: 8)
    { m: 8, d: 5, name: "العمل الخيري", desc: "لتشجيع العمل التطوعي والخيري", category: "اجتماعي" },
    { m: 8, d: 8, name: "يوم محو الأمية", desc: "للحد من الأمية حول العالم", category: "ثقافي" },
    { m: 8, d: 15, name: "يوم الديمقراطية", desc: "للاحتفاء بمبادئ الديمقراطية والتعبير", category: "عالمي" },
    { m: 8, d: 16, name: "حفظ طبقة الأوزون", desc: "للتوعية بأهمية الغلاف الجوي", category: "بيئي" },
    { m: 8, d: 21, name: "يوم السلام", desc: "للترويج لإنهاء الصراعات", category: "عالمي" },
    { m: 8, d: 23, name: "اليوم الوطني السعودي", desc: "احتفال المملكة العربية السعودية بتوحيدها", category: "عالمي", dot: '#006c35', bg: '#e0f2e9', text: '#006c35' },
    { m: 8, d: 27, name: "يوم السياحة العالمي", desc: "لتسليط الضوء على أهمية القطاع السياحي", category: "عالمي" },
    { m: 8, d: 29, name: "يوم القلب العالمي", desc: "للتوعية بأمراض القلب وأهمية صحته", category: "صحي" },
    { m: 8, d: 30, name: "يوم الترجمة العالمي", desc: "للاحتفاء بالترجمة وحوار الحضارات", category: "ثقافي" },

    // October (m: 9)
    { m: 9, d: 1, name: "القهوة / المسنين", desc: "للاحتفاء بعشاق القهوة وتقدير كبار السن", category: "تجاري" },
    { m: 9, d: 2, name: "يوم اللاعنف", desc: "لترسيخ ثقافة السلام بعيداً عن التعنيف", category: "عالمي" },
    { m: 9, d: 5, name: "يوم المعلم العالمي", desc: "لتكريم وتقدير المعلمين ودورهم", category: "ثقافي" },
    { m: 9, d: 9, name: "يوم البريد العالمي", desc: "توعية حول أثر خدمات البريد", category: "عالمي" },
    { m: 9, d: 10, name: "الصحة النفسية", desc: "للتوعية بأهمية الصحة العقلية", category: "صحي" },
    { m: 9, d: 11, name: "يوم الفتاة العالمي", desc: "للاعتراف بحقوق الفتيات والتحديات التي تواجههن", category: "اجتماعي" },
    { m: 9, d: 16, name: "يوم الأغذية العالمي", desc: "للحد من الجوع والأمن الغذائي", category: "صحي" },
    { m: 9, d: 17, name: "القضاء على الفقر", desc: "لدعم ومساندة من يعانون الفقرات", category: "اجتماعي" },
    { m: 9, d: 24, name: "يوم الأمم المتحدة", desc: "الاحتفال بذكرى تأسيس منظمة الأمم المتحدة", category: "عالمي" },
    { m: 9, d: 31, name: "اليوم العالمي للمدن", desc: "لتشجيع التوسع الحضري المستدام", category: "عالمي" },

    // November (m: 10)
    { m: 10, d: 1, name: "يوم النباتيين العالمي", desc: "لتشجيع النظم الغذائية النباتية", category: "صحي" },
    { m: 10, d: 10, name: "العلوم من أجل السلام", desc: "ربط العلم والتنمية بمساعي السلام", category: "عالمي" },
    { m: 10, d: 14, name: "يوم السكري العالمي", desc: "للتوعية بمرض السكري وطرق تجنبه", category: "صحي" },
    { m: 10, d: 16, name: "يوم التسامح", desc: "لترسيخ مفهوم التسامح بين الشعوب", category: "اجتماعي" },
    { m: 10, d: 19, name: "اليوم الدولي للرجل", desc: "للاعتراف بإسهامات الرجل وخاصة الصحية", category: "اجتماعي" },
    { m: 10, d: 20, name: "يوم الطفل العالمي", desc: "لتعزيز الترابط الدولي والتوعية بحقوق الأطفال", category: "اجتماعي" },
    { m: 10, d: 21, name: "يوم التلفزيون", desc: "لتقدير الأثر والتأثير المتلفز", category: "ثقافي" },

    // December (m: 11)
    { m: 11, d: 1, name: "اليوم العالمي للإيدز", desc: "للتوعية بمرض نقص المناعة", category: "صحي" },
    { m: 11, d: 2, name: "إلغاء الرق", desc: "للتأكيد على القضاء على الاستعباد", category: "اجتماعي" },
    { m: 11, d: 3, name: "ذوي الإعاقة", desc: "لدعم دمج الأشخاص ذوي الإعاقة", category: "اجتماعي" },
    { m: 11, d: 5, name: "يوم المتطوعين", desc: "للإشادة بالمتطوعين وأعمالهم", category: "اجتماعي" },
    { m: 11, d: 9, name: "مكافحة الفساد", desc: "للتوعية بمخاطر الفساد وتعزيز النزاهة", category: "عالمي" },
    { m: 11, d: 10, name: "حقوق الإنسان", desc: "الاحتفاء بالإعلان العالمي لحقوق الإنسان", category: "عالمي" },
    { m: 11, d: 11, name: "اليوم الدولي للجبال", desc: "للتوعية بأهمية التنمية الجبلية", category: "بيئي" },
    { m: 11, d: 18, name: "اللغة العربية / المهاجرين", desc: "للاحتفاء بلغة الضاد، وللتوعية بحقوق المهاجرين", category: "ثقافي" },
    { m: 11, d: 20, name: "التضامن الإنساني", desc: "للوقوف جنباً إلى جنب كبشر", category: "اجتماعي" }
];

window.restoreMonthEvents = function(monthIndex) {
    const boardKey = `hiddenSocialEvents_${activeBoardId || 'default'}`;
    let hidden = JSON.parse(localStorage.getItem(boardKey) || '[]');
    const originalLength = hidden.length;
    hidden = hidden.filter(id => !id.startsWith(`${monthIndex}-`));
    if (hidden.length !== originalLength) {
        localStorage.setItem(boardKey, JSON.stringify(hidden));
        // Force a re-render to show them
        if (typeof render === 'function') render();
    }
};

window.hideAllMonthEvents = function(monthIndex) {
    const boardKey = `hiddenSocialEvents_${activeBoardId || 'default'}`;
    let hidden = JSON.parse(localStorage.getItem(boardKey) || '[]');
    
    const monthEvents = window.specialAwarenessDays.filter(e => e.m === monthIndex);
    
    let changed = false;
    monthEvents.forEach(e => {
        const eventId = `${e.m}-${e.d}`;
        if (!hidden.includes(eventId)) {
            hidden.push(eventId);
            changed = true;
        }
    });
    
    if (changed) {
        localStorage.setItem(boardKey, JSON.stringify(hidden));
        if (typeof render === 'function') render();
    }
};

window.openCreatePostModal = function(postId = null) {
    if (createPostModal) {
        window.currentEditingSocialPostId = postId;
        const textArea = document.querySelector('.sm-textarea');
        const publishToggles = createPostModal.querySelectorAll('.sm-toggle-btn');
        
        // Reset modal fields first
        if (textArea) textArea.value = '';
        if (window.clearMediaUpload) window.clearMediaUpload(); // clears gallery
        publishToggles.forEach(b => b.classList.remove('active'));
        const draftBtn = Array.from(publishToggles).find(b => b.textContent.trim() === 'مسودة');
        if (draftBtn) draftBtn.click();
        
        let targetOpt = window.activeSocialDateOptions;
        
        // Calculate and show post number indicator
        let postNum = 1;
        const activeBoard = boards.find(b => b.id === activeBoardId);
        if (activeBoard && activeBoard.cards && targetOpt) {
            const targetDateStr = `${targetOpt.year}-${targetOpt.month}-${targetOpt.date}`;
            const dayPosts = activeBoard.cards.filter(c => c.dateStr === targetDateStr);
            
            if (postId) {
                const idx = dayPosts.findIndex(c => c.id === postId);
                if (idx > -1) postNum = idx + 1;
            } else {
                postNum = dayPosts.length + 1;
            }
        }
        
        const indicator = document.getElementById('smActivePostIndicator');
        const numSpan = document.getElementById('smActivePostNum');
        if (indicator && numSpan) {
            numSpan.textContent = postNum;
            indicator.style.display = 'flex';
        }
        
        if (postId) {
            const activeBoard = boards.find(b => b.id === activeBoardId);
            if (activeBoard && activeBoard.cards) {
                const post = activeBoard.cards.find(c => c.id === postId);
                if (post) {
                    if (textArea) textArea.value = post.fullText || post.description || '';
                    
                    // Manually inject gallery items safely
                    const mediaItems = post.mediaItems || (post.mediaObj ? [post.mediaObj] : []);
                    if (mediaItems.length > 0) {
                        const previewContainer = document.getElementById('smMediaPreviewContainer');
                        const uploadPrompt = document.getElementById('smUploadPrompt');
                        const gallery = document.getElementById('smMediaGallery');
                        
                        if (previewContainer && gallery) {
                            previewContainer.style.display = 'block';
                            gallery.innerHTML = ''; // Ensure clear
                            
                            mediaItems.forEach((mi, index) => {
                                const wrap = document.createElement('div');
                                wrap.style.cssText = 'flex-shrink: 0; width: 80px; height: 80px; border-radius: 8px; position: relative; background:#fff; border: 1px solid #e2e8f0; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.1);';
                                
                                const delBtn = `<button style="position: absolute; top: 4px; right: 4px; z-index: 5; background: #ef4444; color: white; border-radius: 50%; width: 16px; height: 16px; border: none; font-size: 10px; display: flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; line-height: 1;" onclick="event.stopPropagation(); window.removeMediaItem(this)">×</button>`;
                                const badge = `<div class="sm-gallery-badge" style="position: absolute; top: 6px; left: 6px; z-index: 10; background: #f97316; color: white; border-radius: 50%; width: 22px; height: 22px; font-size: 11px; font-weight: bold; display: flex; align-items: center; justify-content: center; box-shadow: 0 1px 3px rgba(0,0,0,0.2);">${index + 1}</div>`;
                                // For loaded dataUrls, estimate MB from base64 length or just use placeholder
                                const sizeMB = mi.dataUrl ? (mi.dataUrl.length * 0.75 / (1024 * 1024)).toFixed(2) : '0.10';
                                const sizeBadge = `<div style="position: absolute; bottom: 4px; left: 50%; transform: translateX(-50%); z-index: 5; background: rgba(0,0,0,0.65); color: white; border-radius: 4px; padding: 2px 4px; font-size: 8px; white-space: nowrap;">MB ${sizeMB}</div>`;
                                
                                if (mi.type === 'frame-io') {
                                    wrap.className = 'frame-io-media';
                                    wrap.setAttribute('data-url', mi.url);
                                    if (mi.thumbnail) wrap.setAttribute('data-thumbnail', mi.thumbnail);
                                    if (mi.mediaType) wrap.setAttribute('data-media-type', mi.mediaType);
                                    if (mi.duration) wrap.setAttribute('data-duration', mi.duration);
                                    wrap.style.cssText = "position: relative; width: 100%; max-width: 160px; border-radius: 8px; overflow: hidden; border: 1px solid #edf2f7; background: #fff; display: flex; flex-direction: column; flex-shrink: 0; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);";
                                    const placeholderId = 'frameIoPlaceholder-' + Date.now() + '-' + index;
                                    let isGoogleDrive = mi.url.includes('drive.google.com');
                                    let labelText = isGoogleDrive ? 'Google Drive' : 'Frame.io';
                                    let visualContent = '';
                                    if (isGoogleDrive) {
                                        visualContent = `<iframe src="${mi.url}" style="width: 100%; height: 100%; border: none; pointer-events: none; z-index:1;"></iframe>`;
                                    } else {
                                        if (mi.thumbnail) {
                                            visualContent = `<img src="${mi.thumbnail}" style="width: 100%; height: 100%; object-fit: contain; position: absolute; top:0; left:0; background: ${mi.thumbnail.includes('frame.io') ? '#f8fafc' : '#000'}; z-index: 1;">`;
                                        } else {
                                            visualContent = `<div style="width: 100%; height: 100%; position: absolute; top:0; left:0; background: #1e293b; display:flex; align-items:center; justify-content:center; color:#94a3b8; font-size:12px; z-index: 1;">لا توجد معاينة</div>`;
                                        }
                                    }
                                    
                                    wrap.innerHTML = `
                                        <div id="${placeholderId}-img" onclick="event.stopPropagation(); window.showFrameIoVideo(null, '${mi.url}', '${placeholderId}')" style="cursor: pointer; width: 100%; aspect-ratio: 9/16; background: #1e293b; display: flex; flex-direction: column; align-items: center; justify-content: center; position: relative; overflow: hidden;">
                                            ${badge}
                                            ${visualContent}
                                            <div onclick="window.toggleMediaType(this, '${placeholderId}', event)" style="cursor: pointer; position: absolute; bottom: 6px; left: 6px; background: rgba(0,0,0,0.7); color: white; padding: 4px 8px; border-radius: 6px; font-size: 11px; font-weight: 600; display: flex; align-items: center; gap: 6px; z-index: 10; transition: all 0.2s;" onmouseover="this.style.background='rgba(0,0,0,0.9)'; this.style.transform='scale(1.05)'" onmouseout="this.style.background='rgba(0,0,0,0.7)'; this.style.transform='scale(1)'">
                                                <span class="type-icon">${mi.mediaType === 'image' ? '🖼️ صورة' : '▶️ فيديو'}</span>
                                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="opacity:0.7"><path d="M12 5v14M5 12h14"></path></svg>
                                            </div>
                                        </div>
                                        <div style="padding: 10px; background: #ffffff; display: flex; justify-content: center; border-top: 1px solid #edf2f7;">
                                            <button onclick="event.stopPropagation(); window.showFrameIoVideo(this, '${mi.url}', '${placeholderId}')" style="display:flex; align-items:center; justify-content:center; gap:6px; width: 100%; background: #3b82f6; color: white; border: none; border-radius: 6px; padding: 8px 0; font-size: 12px; font-weight: 600; cursor: pointer; transition: background 0.2s;">
                                                ${mi.mediaType === 'image' 
                                                    ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg> عرض الصورة` 
                                                    : `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> عرض الفيديو ${mi.duration ? '('+mi.duration+')' : ''}`
                                                }
                                            </button>
                                        </div>
                                        <button onclick="event.stopPropagation(); window.removeMediaItem(this.closest('.frame-io-media'))" style="position:absolute; top:6px; right:6px; width:22px; height:22px; border-radius:50%; background:rgba(255,255,255,0.95); border:none; display:flex; align-items:center; justify-content:center; cursor:pointer; color:#e53e3e; font-weight:bold; font-size:14px; box-shadow:0 1px 3px rgba(0,0,0,0.2); z-index:10; line-height: 1;">×</button>
                                    `;
                                } else {
                                    wrap.style.cssText = 'position: relative; width: 100%; max-width: 160px; border-radius: 8px; overflow: hidden; border: 1px solid #edf2f7; background: #fff; display: flex; flex-direction: column; flex-shrink: 0; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);';
                                    const mediaTypeLabel = mi.type === 'video' ? 'فيديو' : 'صورة';
                                    const mediaElem = mi.type === 'video' 
                                        ? `<video class="sm-gallery-vid" src="${mi.dataUrl}" style="width: 100%; height: 100%; object-fit: cover; position: absolute; top:0; left:0; z-index: 1;" muted></video>`
                                        : `<img class="sm-gallery-img" src="${mi.dataUrl}" style="width: 100%; height: 100%; object-fit: cover; position: absolute; top:0; left:0; z-index: 1;">`;
                                    const clickHandler = mi.type === 'video' ? `window.viewMediaFull('${mi.dataUrl}', 'video')` : `window.viewMediaFull('${mi.dataUrl}', 'image')`;
                                    
                                    wrap.innerHTML = `
                                        <div style="width: 100%; aspect-ratio: 9/16; background: #1e293b; position: relative; overflow: hidden; cursor:pointer;" onclick="${clickHandler}">
                                            ${mediaElem}
                                            ${delBtn}
                                            ${badge}
                                            ${sizeBadge}
                                        </div>
                                        <div style="padding: 10px; background: #ffffff; display: flex; justify-content: center; border-top: 1px solid #edf2f7;">
                                            <button onclick="${clickHandler}" style="width: 100%; background: #3b82f6; color: white; border: none; border-radius: 6px; padding: 8px 0; font-size: 12px; font-weight: 600; cursor: pointer; transition: background 0.2s;">
                                                عرض ال${mediaTypeLabel}
                                            </button>
                                        </div>
                                    `;
                                }
                                gallery.appendChild(wrap);
                            });
                        }
                    }
                    
                    // Match toggle 
                    if (post.status) {
                        publishToggles.forEach(b => {
                            b.classList.remove('active');
                            if (b.textContent.trim() === post.status) b.classList.add('active');
                        });
                        // Wait for modal transition then trigger the toggle logic 
                        setTimeout(() => {
                            const activeBtn = Array.from(publishToggles).find(b => b.classList.contains('active'));
                            if (activeBtn) activeBtn.click();
                        }, 50);
                    }
                    
                    // Set correct date target
                    if (post.dateStr) {
                        const parts = post.dateStr.split('-');
                        targetOpt = { year: parseInt(parts[0]), month: parseInt(parts[1]), date: parseInt(parts[2]) };
                        window.activeSocialDateOptions = targetOpt; // update exact selection
                    }
                }
            }
        }
        
        const subtitle = document.getElementById('createPostSubtitle');
        if (subtitle && targetOpt) {
            const monthNamesArabic = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
            const dayNamesArabic = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
            const d = new Date(targetOpt.year, targetOpt.month, targetOpt.date);
            const dayOfWeekArabic = dayNamesArabic[d.getDay()];
            const monthText = monthNamesArabic[targetOpt.month];
            
            subtitle.textContent = `للنشر يوم: ${dayOfWeekArabic} ${targetOpt.date} ${monthText} ${targetOpt.year}`;
            subtitle.style.fontWeight = '600';
            subtitle.style.color = '#f97316';
        } else if (subtitle) {
            subtitle.textContent = 'أنشئ وانشر محتواك على منصاتك';
            subtitle.style.fontWeight = 'normal';
            subtitle.style.color = '#718096';
        }
        
        const existingPostsArea = document.getElementById('smModalExistingPostsArea');
        if (existingPostsArea && targetOpt) {
            existingPostsArea.innerHTML = '';
            const activeBoard = boards.find(b => b.id === activeBoardId);
            if (activeBoard && activeBoard.cards) {
                const targetDateStr = `${targetOpt.year}-${targetOpt.month}-${targetOpt.date}`;
                let dayPosts = activeBoard.cards.filter(c => c.dateStr === targetDateStr);
                
                if (dayPosts.length > 0 || postId) {
                    let html = `<h4 style="font-size:12px; color:#64748b; margin-bottom:8px; font-weight:600;">منشورات هذا اليوم:</h4><div id="smModalPostsList" style="display:flex; flex-direction:column; gap:6px;">`;
                    
                    html += dayPosts.map((p, idx) => {
                        const safeFullText = p.fullText ? window.smEscapeHTML(p.fullText) : '';
                        const safeDesc = p.description ? window.smEscapeHTML(p.description) : '';
                        const textSnippetRaw = p.fullText ? p.fullText.substring(0, 30) + '...' : (p.description ? p.description.substring(0, 30) + '...' : 'مسودة منشور...');
                        const textSnippet = window.smEscapeHTML(textSnippetRaw);
                        const items = p.mediaItems || (p.mediaObj ? [p.mediaObj] : []);
                        
                        let mediaThumb = `<div style="font-size:12px; margin-left:6px; flex-shrink:0;">📝</div>`;
                        if (items.length > 0) {
                            const m = items[0];
                            if (m.dataUrl && (!m.type || m.type === 'image')) {
                                mediaThumb = `<img src="${m.dataUrl}" style="width:24px; height:24px; border-radius:4px; object-fit:cover; margin-left:6px; flex-shrink:0;">`;
                            } else if (m.thumbnail) {
                                mediaThumb = `<img src="${m.thumbnail}" style="width:24px; height:24px; border-radius:4px; object-fit:cover; margin-left:6px; flex-shrink:0;">`;
                            } else if (m.type === 'frame-io' || m.type === 'video' || (m.dataUrl && m.dataUrl.startsWith('data:video/'))) {
                                mediaThumb = `<div style="width:24px; height:24px; border-radius:4px; background:#1e293b; color:white; display:flex; align-items:center; justify-content:center; margin-left:6px; flex-shrink:0;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg></div>`;
                            }
                        }
                        
                        const isActive = p.id === postId;
                        let bg = isActive ? '#eff6ff' : '#ffffff';
                        let border = isActive ? '1px solid #3b82f6' : '1px solid #e2e8f0';
                        let accentColor = '#94a3b8'; 
                        
                        if (!isActive) {
                            if (p.status === 'فوري') { bg = '#f0fdf4'; border = '1px solid #bbf7d0'; accentColor = '#22c55e'; }
                            else if (p.status === 'جدولة') { bg = '#fffbeb'; border = '1px solid #fde68a'; accentColor = '#f59e0b'; }
                        } else {
                            if (p.status === 'فوري') accentColor = '#22c55e';
                            else if (p.status === 'جدولة') accentColor = '#f59e0b';
                        }
                        
                        const hoverStyle = isActive ? "" : "onmouseover=\"this.style.transform='scale(1.02)'\" onmouseout=\"this.style.transform='scale(1)'\"";
                        const clickEvt = isActive ? "" : `onclick="const ta = document.querySelector('.sm-textarea'); const hi = document.getElementById('smMediaInput'); if((ta && ta.value.trim()) || (hi && hi.files.length>0) || document.getElementById('smMediaGallery').children.length > 0) window.saveSocialDraft(true); setTimeout(() => window.openCreatePostModal('${p.id}'), 100);"`;
                        const pointerEvt = isActive ? "pointer-events: none; opacity: 0.9;" : "cursor: pointer;";
                        const shadow = isActive ? "box-shadow: 0 0 0 2px rgba(59,130,246,0.3);" : "box-shadow: 0 1px 2px rgba(0,0,0,0.05);";

                        return `
                        <div data-id="${p.id}" ${clickEvt} ${hoverStyle} title="${safeFullText || safeDesc || ''}" style="padding: 6px; border-radius: 6px; background: ${bg}; border: ${border}; border-right: 3px solid ${accentColor}; font-size: 11px; color: #1e293b; display: flex; align-items: center; transition: transform 0.1s; direction: rtl; ${pointerEvt} ${shadow}">
                            <div class="sm-sidebar-drag-handle" style="font-weight: 800; color: #cbd5e1; font-size: 14px; margin-left: 8px; cursor: grab; display: flex; align-items: center; justify-content: center; pointer-events: auto;" onclick="event.stopPropagation();">${idx + 1}</div>
                            ${mediaThumb}
                            <div style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; font-weight: ${isActive ? '700' : '500'}; color: ${isActive ? '#1d4ed8' : '#1e293b'}; margin-left: 4px;">${textSnippet}</div>
                            <button onclick="event.stopPropagation(); window.deleteSocialPost('${p.id}')" style="background: none; border: none; color: #ef4444; cursor: pointer; padding: 4px; border-radius: 4px; pointer-events: auto; display: flex; align-items: center; justify-content: center; opacity: 0.7; transition: all 0.2s;" onmouseover="this.style.opacity='1'; this.style.background='#fee2e2';" onmouseout="this.style.opacity='0.7'; this.style.background='transparent';" title="حذف المنشور">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>
                            </button>
                        </div>`;
                    }).join('');
                    
                    html += `</div>
                        <button onclick="const ta = document.querySelector('.sm-textarea'); const hi = document.getElementById('smMediaInput'); if((ta && ta.value.trim()) || (hi && hi.files.length>0) || document.getElementById('smMediaGallery').children.length > 0) window.saveSocialDraft(true); setTimeout(() => window.openCreatePostModal(null), 100);" style="width: 100%; border: dashed 1px #cbd5e1; background: #f8fafc; color: #3b82f6; padding: 6px; border-radius: 6px; cursor: pointer; display: flex; justify-content: center; align-items: center; font-size: 11px; font-weight: 600; transition: background 0.2s; margin-top: 4px;" onmouseover="this.style.background='#f1f5f9';" onmouseout="this.style.background='#f8fafc';">
                            + إضافة منشور جديد
                        </button>
                    `;
                    
                    existingPostsArea.innerHTML = html;
                    existingPostsArea.style.display = 'block';
                    
                    setTimeout(() => {
                        const listEl = document.getElementById('smModalPostsList');
                        if (listEl && typeof Sortable !== 'undefined') {
                            new Sortable(listEl, {
                                animation: 150,
                                handle: '.sm-sidebar-drag-handle',
                                onEnd: function () {
                                    const board = boards.find(b => b.id === activeBoardId);
                                    if (board && board.cards) {
                                        const dateStr = `${targetOpt.year}-${targetOpt.month}-${targetOpt.date}`;
                                        const originalDayCards = board.cards.filter(c => c.dateStr === dateStr);
                                        const newOrderDOMIds = Array.from(listEl.children).map(c => c.getAttribute('data-id')).filter(id => id);
                                        const rearrangedDayCards = newOrderDOMIds.map(id => originalDayCards.find(c => c.id === id)).filter(c => c);
                                        
                                        let replacementIndex = 0;
                                        board.cards = board.cards.map(c => {
                                            if (c.dateStr === dateStr) {
                                                const replacementCard = rearrangedDayCards[replacementIndex];
                                                replacementIndex++;
                                                return replacementCard;
                                            }
                                            return c;
                                        });
                                        
                                        saveState();
                                        render();
                                        setTimeout(() => window.openCreatePostModal(window.currentEditingSocialPostId), 50);
                                    }
                                }
                            });
                        }
                    }, 50);
                } else {
                    existingPostsArea.style.display = 'none';
                }
            } else {
                existingPostsArea.style.display = 'none';
            }
        }
        
        createPostModal.classList.add('active');
    }
};
const closeCreatePostModal = document.getElementById('closeCreatePostModal');
const pipedriveDomainInput = document.getElementById('pipedriveDomain');
const pipedriveTokenInput = document.getElementById('pipedriveToken');
const fetchPipedrivePipelinesBtn = document.getElementById('fetchPipedrivePipelinesBtn');
const pipedrivePipelineSelectGroup = document.getElementById('pipedrivePipelineSelectGroup');
const pipedrivePipelineSelect = document.getElementById('pipedrivePipelineSelect');
const savePipedriveSettingsBtn = document.getElementById('savePipedriveSettingsBtn');

if (closePipedriveSettingsModal) {
    if(closePipedriveSettingsModal) closePipedriveSettingsModal.onclick = () => pipedriveSettingsModal.classList.remove('active');
}

if (closeCreatePostModal && createPostModal) {
    const handleModalDismiss = () => {
        const textArea = document.querySelector('.sm-textarea');
        const textContent = textArea ? textArea.value.trim() : '';
        const gallery = document.getElementById('smMediaGallery');
        const hasGalleryItems = gallery && gallery.children.length > 0;
        
        const isEmpty = !textContent && !hasGalleryItems;
        
        if (isEmpty) {
            if (window.currentEditingSocialPostId) {
                // Automatically delete the draft if it becomes completely empty
                const board = boards.find(b => b.id === activeBoardId);
                if (board) {
                    const idx = board.cards.findIndex(c => c.id === window.currentEditingSocialPostId);
                    if (idx > -1) {
                        board.cards.splice(idx, 1);
                        saveState();
                        render();
                    }
                }
            }
        } else {
            window.saveSocialDraft(true); // Save current state safely into draft before closing
        }
        
        createPostModal.classList.remove('active');
        if (textArea) textArea.value = '';
        if (window.clearMediaUpload) window.clearMediaUpload();
    };

    if(closeCreatePostModal) closeCreatePostModal.onclick = handleModalDismiss;
    
    // Close modal if clicking outside the content box
    if(createPostModal) createPostModal.addEventListener('click', (e) => {
        if (e.target === createPostModal) {
            handleModalDismiss();
        }
    });

    // Also bind Cancel button inside modal body
    const cancelBtn = createPostModal.querySelector('.sm-btn-cancel');
    if (cancelBtn) if(cancelBtn) cancelBtn.onclick = handleModalDismiss;

    // Bind Publish Mode toggles
    const publishToggles = createPostModal.querySelectorAll('.sm-toggle-btn');
    const optionalWrapper = document.getElementById('sm-optional-fields-wrapper');
    const primaryActionBtn = document.getElementById('sm-primary-action-btn');
    if (primaryActionBtn) {
        if(primaryActionBtn) primaryActionBtn.onclick = () => window.saveSocialDraft();
    }

    if (publishToggles.length > 0) {
        publishToggles.forEach(btn => {
            if(btn) btn.onclick = () => {
                publishToggles.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                
                const mode = btn.textContent.trim();
                
                if (mode === 'مسودة') {
                    if (optionalWrapper) optionalWrapper.classList.add('collapsed');
                    if (primaryActionBtn) primaryActionBtn.textContent = 'حفظ كمسودة';
                } else if (mode === 'فوري') {
                    if (optionalWrapper) optionalWrapper.classList.add('collapsed');
                    if (primaryActionBtn) primaryActionBtn.textContent = 'نشر الآن';
                } else {
                    if (optionalWrapper) optionalWrapper.classList.remove('collapsed');
                    if (primaryActionBtn) primaryActionBtn.textContent = 'جدولة المنشور';
                    
                    const dateInput = createPostModal.querySelector('.sm-date-input');
                    if (dateInput && window.activeSocialDateOptions) {
                        const d = window.activeSocialDateOptions.date.toString().padStart(2, '0');
                        const m = (window.activeSocialDateOptions.month + 1).toString().padStart(2, '0');
                        const y = window.activeSocialDateOptions.year;
                        dateInput.value = `${d}/${m}/${y}`;
                    }
                }
            };
        });
    }
}

function openPipedriveSettingsModal() {
    pipedriveDomainInput.value = localStorage.getItem('pipedriveDomain') || '';
    pipedriveTokenInput.value = localStorage.getItem('pipedriveToken') || '';
    pipedrivePipelineSelectGroup.style.display = 'none';
    pipedrivePipelineSelect.innerHTML = '';
    pipedriveSettingsModal.classList.add('active');
}

if (fetchPipedrivePipelinesBtn) {
    if(fetchPipedrivePipelinesBtn) fetchPipedrivePipelinesBtn.onclick = async () => {
        let domain = pipedriveDomainInput.value.trim();
        if (domain.includes('://')) domain = domain.split('://')[1];
        domain = domain.split('.')[0];
        pipedriveDomainInput.value = domain;
        const token = pipedriveTokenInput.value.trim();
        if(!domain || !token) {
            showToast("Enter both Domain and Token first");
            return;
        }
        
        const btnText = fetchPipedrivePipelinesBtn.textContent;
        fetchPipedrivePipelinesBtn.textContent = "Fetching...";
        
        try {
            const res = await fetch(`https://${domain}.pipedrive.com/api/v1/pipelines?api_token=${token}`);
            if(!res.ok) throw new Error("Invalid credentials");
            const payload = await res.json();
            const fetchedPipelines = payload.data || [];
            
            pipedrivePipelineSelect.innerHTML = '<option value="">-- Choose a Pipeline to Link --</option>';
            fetchedPipelines.forEach(p => {
                const opt = document.createElement('option');
                opt.value = p.id;
                opt.textContent = p.name;
                const curBoard = boards.find(b2 => b2.id === activeBoardId);
                if(curBoard && curBoard.pipedrivePipelineId == p.id) opt.selected = true;
                pipedrivePipelineSelect.appendChild(opt);
            });
            
            pipedrivePipelineSelectGroup.style.display = 'block';
        } catch (err) {
            showToast("Failed to fetch Pipedrive pipelines. Check API token or Domain.");
        } finally {
            fetchPipedrivePipelinesBtn.textContent = btnText;
        }
    };
}

if (savePipedriveSettingsBtn) {
    if(savePipedriveSettingsBtn) savePipedriveSettingsBtn.onclick = () => {
        let domain = pipedriveDomainInput.value.trim();
        if (domain.includes('://')) domain = domain.split('://')[1];
        domain = domain.split('.')[0];
        pipedriveDomainInput.value = domain;
        const token = pipedriveTokenInput.value.trim();
        localStorage.setItem('pipedriveDomain', domain);
        localStorage.setItem('pipedriveToken', token);
        
        pipedriveDomain = domain;
        pipedriveToken = token;
        
        const curBoard = boards.find(b => b.id === activeBoardId);
        if (curBoard) {
            const selectedPipelineId = pipedrivePipelineSelect.value;
            if (selectedPipelineId) {
                curBoard.pipedrivePipelineId = selectedPipelineId;
                curBoard.pipedrivePipelineName = pipedrivePipelineSelect.options[pipedrivePipelineSelect.selectedIndex].text;
                showToast(`Linked to Pipedrive!`);
            } else {
                curBoard.pipedrivePipelineId = null;
                showToast("Saved Credentials");
            }
            saveState();
            render(); 
        }
        
        pipedriveSettingsModal.classList.remove('active');
    };
}

const trelloMappingModal = document.getElementById('trelloMappingModal');
const closeTrelloMappingModal = document.getElementById('closeTrelloMappingModal');
const trelloTrackerCheckboxes = document.getElementById('trelloTrackerCheckboxes');
const trelloSpawnDirection = document.getElementById('trelloSpawnDirection');
const generateTrelloTrackersBtn = document.getElementById('generateTrelloTrackersBtn');
const trelloSelectAllBtn = document.getElementById('trelloSelectAllBtn');
let pendingSourceList = null;

if (trelloSelectAllBtn) {
    if(trelloSelectAllBtn) trelloSelectAllBtn.onclick = () => {
        const checkboxes = document.querySelectorAll('.trello-tracker-cb');
        const allChecked = Array.from(checkboxes).every(cb => cb.checked);
        checkboxes.forEach(cb => cb.checked = !allChecked);
        trelloSelectAllBtn.textContent = allChecked ? 'Select All' : 'Deselect All';
    };
}

if (closeTrelloMappingModal) {
    if(closeTrelloMappingModal) closeTrelloMappingModal.onclick = () => trelloMappingModal.classList.remove('active');
}

let pendingLayoutList = null;
const trelloLayoutModal = document.getElementById('trelloLayoutModal');
const layoutSpacingX = document.getElementById('layoutSpacingX');
const layoutSpacingY = document.getElementById('layoutSpacingY');

if (document.getElementById('closeTrelloLayoutModal')) {
    document.getElementById('closeTrelloLayoutModal').onclick = () => {
        trelloLayoutModal.classList.remove('active');
    };
}

if (document.getElementById('saveTrelloLayoutBtn')) {
    document.getElementById('saveTrelloLayoutBtn').onclick = () => {
        if (pendingLayoutList) {
            pendingLayoutList.trelloOffsetX = parseInt(layoutSpacingX.value) || 0;
            pendingLayoutList.trelloSpacingY = parseInt(layoutSpacingY.value) || 60;
            pendingLayoutList.trelloAlignType = 'top'; // Hardcoded fallback for existing math
            const curBoard = boards.find(b => b.id === activeBoardId);
            if (curBoard && window.applySmartPacking) window.applySmartPacking(curBoard);
            saveState();
            if (typeof render === 'function') render();
            trelloLayoutModal.classList.remove('active');
        }
    };
}

window.openTrelloLayoutModal = function(list) {
    pendingLayoutList = list;
    if (layoutSpacingX) layoutSpacingX.value = list.trelloOffsetX !== undefined ? list.trelloOffsetX : 0;
    if (layoutSpacingY) layoutSpacingY.value = list.trelloSpacingY !== undefined ? list.trelloSpacingY : 60;
    if (trelloLayoutModal) trelloLayoutModal.classList.add('active');
};

let pendingAdsLayoutList = null;
const adsLayoutModal = document.getElementById('adsLayoutModal');
const adsLayoutSpacingX = document.getElementById('adsLayoutSpacingX');
const adsLayoutSpacingY = document.getElementById('adsLayoutSpacingY');

if (document.getElementById('closeAdsLayoutModal')) {
    document.getElementById('closeAdsLayoutModal').onclick = () => {
        adsLayoutModal.classList.remove('active');
    };
}

if (document.getElementById('saveAdsLayoutBtn')) {
    document.getElementById('saveAdsLayoutBtn').onclick = () => {
        if (pendingAdsLayoutList) {
            pendingAdsLayoutList.adsOffsetX = parseInt(adsLayoutSpacingX.value) || 0;
            pendingAdsLayoutList.adsSpacingY = parseInt(adsLayoutSpacingY.value) || 60;
            pendingAdsLayoutList.adsOffsetY = 600; // Hardcoded fallback for existing math
            pendingAdsLayoutList.adsAlignType = 'top'; // Hardcoded fallback for existing math
            
            const curBoard = boards.find(b => b.id === activeBoardId);
            if (curBoard && window.applySmartPacking) window.applySmartPacking(curBoard);
            
            saveState();
            if (typeof render === 'function') render();
            adsLayoutModal.classList.remove('active');
        }
    };
}

window.openAdsLayoutModal = function(list) {
    pendingAdsLayoutList = list;
    if (adsLayoutSpacingX) adsLayoutSpacingX.value = list.adsOffsetX !== undefined ? list.adsOffsetX : 0;
    if (adsLayoutSpacingY) adsLayoutSpacingY.value = list.adsSpacingY !== undefined ? list.adsSpacingY : 60;
    if (adsLayoutModal) adsLayoutModal.classList.add('active');
};

async function openTrelloMappingGenerator(sourceList, trackerType = 'trello') {
    window.pendingTrackerType = trackerType;
    const curBoard = boards.find(b => b.id === activeBoardId);
    if (!trelloKey || !trelloToken || !curBoard) {
        showToast("Enter Trello Key and Token in settings first!");
        return;
    }
    
    pendingSourceList = sourceList;
    if (trelloSelectAllBtn) trelloSelectAllBtn.textContent = 'Select All';
    
    const existingConnections = (curBoard.connections || []).filter(c => c.source === sourceList.id);
    const typeMatch = window.pendingTrackerType || 'trello';
    const existingTrackers = existingConnections.map(c => curBoard.lists.find(l => l.id === c.target)).filter(l => Boolean(l) && (l.trackerType || 'trello') === typeMatch);
    const existingTrackerTrelloIds = existingTrackers.map(l => l.trelloListId).filter(Boolean);
    
    let preSelectedBoardId = null;
    let preSelectedSourcePort = 'top';
    let preSelectedTargetPort = 'auto';

    if (existingTrackers.length > 0) {
        if (existingTrackers[0].trelloBoardId) preSelectedBoardId = existingTrackers[0].trelloBoardId;
        if (existingConnections.length > 0) {
            preSelectedSourcePort = existingConnections[0].sourcePort || 'top';
            
            const opp = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
            if (existingConnections[0].targetPort !== opp[preSelectedSourcePort]) {
                preSelectedTargetPort = existingConnections[0].targetPort || 'auto';
            }
        }
    }
    
    trelloSpawnDirection.value = preSelectedSourcePort;
    const targetPortSelect = document.getElementById('trelloTargetPort');
    if (targetPortSelect) targetPortSelect.value = preSelectedTargetPort;

    const boardSelect = document.getElementById('trelloMappingBoardSelect');
    
    try {
        const boardsRes = await fetch(`https://api.trello.com/1/members/me/boards?fields=name,url&key=${trelloKey}&token=${trelloToken}`);
        if(!boardsRes.ok) throw new Error("Failed to fetch boards");
        const tBoards = await boardsRes.json();
        
        if (boardSelect) {
            boardSelect.innerHTML = '<option value="">-- Choose a Board --</option>';
            tBoards.forEach(b => {
                const opt = document.createElement('option');
                opt.value = b.id;
                opt.textContent = b.name;
                
                if (preSelectedBoardId) {
                    if (preSelectedBoardId === b.id) opt.selected = true;
                } else if (curBoard.trelloBoardId === b.id) {
                    opt.selected = true;
                }
                
                boardSelect.appendChild(opt);
            });
            
            const fetchListsForBoard = async (boardId) => {
                trelloTrackerCheckboxes.innerHTML = '<div style="padding:10px; font-size:13px; color:#5e6c84;">Loading lists...</div>';
                const premiumSelect = document.getElementById('trelloPremiumListSelect');
                if (premiumSelect) premiumSelect.innerHTML = '<option value="">-- None --</option>';
                try {
                    const res = await fetch(`https://api.trello.com/1/boards/${boardId}/lists?key=${trelloKey}&token=${trelloToken}`);
                    if(!res.ok) throw new Error("Failed parameter");
                    const tLists = await res.json();
                    
                    trelloTrackerCheckboxes.innerHTML = '';
                    tLists.forEach(tl => {
                        const row = document.createElement('label');
                        row.style.display = 'flex';
                        row.style.alignItems = 'center';
                        row.style.padding = '10px 12px';
                        row.style.margin = '0 0 6px 0';
                        row.style.borderRadius = '6px';
                        row.style.background = '#ffffff';
                        row.style.border = '1px solid #dfe1e6';
                        row.style.cursor = 'pointer';
                        row.style.transition = 'all 0.2s ease';
                        row.onmouseenter = () => { row.style.boxShadow = '0 2px 4px rgba(9, 30, 66, 0.08)'; row.style.borderColor = 'var(--primary-color)'; };
                        row.onmouseleave = () => { row.style.boxShadow = 'none'; row.style.borderColor = '#dfe1e6'; };

                        const cb = document.createElement('input');
                        cb.type = 'checkbox';
                        cb.value = tl.id;
                        cb.className = 'trello-tracker-cb';
                        cb.dataset.name = tl.name;
                        cb.style.cursor = 'pointer';
                        cb.style.margin = '0';
                        const isPremiumList = existingTrackers.some(l => l.trelloListId === tl.id && l.isPremium);
                        cb.checked = existingTrackerTrelloIds.includes(tl.id) && !isPremiumList;

                        const span = document.createElement('span');
                        span.textContent = tl.name;
                        span.style.marginLeft = '12px';
                        span.style.fontSize = '14px';
                        span.style.color = 'var(--text-color)';
                        span.style.fontWeight = '500';

                        row.appendChild(cb);
                        row.appendChild(span);
                        trelloTrackerCheckboxes.appendChild(row);

                        if (premiumSelect) {
                            const opt = document.createElement('option');
                            opt.value = tl.id;
                            opt.textContent = tl.name;
                            premiumSelect.appendChild(opt);
                        }
                    });

                    if (premiumSelect) {
                        const premiumTracker = existingTrackers.find(l => l.isPremium);
                        if (premiumTracker && premiumTracker.trelloListId) {
                            premiumSelect.value = premiumTracker.trelloListId;
                        }
                    }
                } catch (err) {
                    showToast("Failed to fetch Trello lists");
                    trelloTrackerCheckboxes.innerHTML = '';
                }
            };

            boardSelect.onchange = () => {
                const selectedBoardId = boardSelect.value;
                if (selectedBoardId) {
                    fetchListsForBoard(selectedBoardId);
                } else {
                    trelloTrackerCheckboxes.innerHTML = '';
                }
            };
            
            if (boardSelect.value) {
                fetchListsForBoard(boardSelect.value);
            } else if (tBoards.length > 0) {
                boardSelect.value = tBoards[0].id;
                fetchListsForBoard(tBoards[0].id);
            } else {
                trelloTrackerCheckboxes.innerHTML = '';
            }
        }
        
        trelloMappingModal.classList.add('active');
    } catch (err) {
        showToast("Failed to fetch Trello boards");
    }
}

const trelloTasksMappingModal = document.getElementById('trelloTasksMappingModal');
const closeTrelloTasksMappingModal = document.getElementById('closeTrelloTasksMappingModal');
const generateTrelloTasksBtn = document.getElementById('generateTrelloTasksBtn');

if (closeTrelloTasksMappingModal) {
    if(closeTrelloTasksMappingModal) closeTrelloTasksMappingModal.onclick = () => trelloTasksMappingModal.classList.remove('active');
}

const serviceCardsModal = document.getElementById('serviceCardsModal');
const closeServiceCardsModal = document.getElementById('closeServiceCardsModal');

if (closeServiceCardsModal) {
    if(closeServiceCardsModal) closeServiceCardsModal.onclick = () => serviceCardsModal.classList.remove('active');
}

function openServiceCardsModal(title, icon, cards) {
    const activeBoard = boards.find(b => b.id === activeBoardId);
    if (!activeBoard) return;
    
    const titleEl = document.getElementById('serviceCardsModalTitle');
    const iconEl = document.getElementById('serviceCardsModalIcon');
    const container = document.getElementById('serviceCardsModalList');
    
    if (titleEl) titleEl.textContent = title;
    if (iconEl) {
        if (icon.includes('<svg')) {
            iconEl.innerHTML = icon.replace(/width="14"/g, 'width="32"').replace(/height="14"/g, 'height="32"');
        } else {
            iconEl.innerHTML = icon;
            iconEl.style.fontSize = '32px';
        }
    }
    
    if (container) {
        container.innerHTML = '';
        if (cards.length === 0) {
            container.innerHTML = '<div style="padding: 20px; text-align: center; color: var(--secondary-color); font-size: 13px;">No clients found for this criteria.</div>';
        } else {
            const formatAgeStr = (ts) => {
                if (!ts) return '';
                const diff = Date.now() - ts;
                if (diff < 0) return '';
                const totalMins = Math.floor(diff / 60000);
                const h = Math.floor(totalMins / 60);
                const d = Math.floor(h / 24);
                if (d === 0) return h === 0 ? `${totalMins}m` : `${h}h`;
                if (d < 30) return `${d}d`;
                const mo = Math.floor(d / 30);
                if (mo < 12) {
                    const remD = d % 30;
                    return remD > 0 ? `${mo}mo ${remD}d` : `${mo}mo`;
                }
                const y = Math.floor(mo / 12);
                const remMo = mo % 12;
                return remMo > 0 ? `${y}y ${remMo}mo` : `${y}y`;
            };

            cards.forEach(card => {
                let ts = card.customCreationTimestamp || card.creationTimestamp;
                if (!ts && card.id && card.id.length >= 13) {
                    const match = String(card.id).replace('loc_', '').match(/^\d{13}/);
                    if (match) ts = parseInt(match[0], 10);
                }
                if (!ts || isNaN(ts) || ts < 1000000000000 || ts > 2500000000000) ts = Date.now();
                const ageStr = formatAgeStr(ts);
                const cardEl = document.createElement('div');
                cardEl.className = 'card';
                cardEl.style.flexDirection = 'row';
                
                const cColor = (activeBoard.cardColors && activeBoard.cardColors[card.id]) ? activeBoard.cardColors[card.id] : (card.color || 'default');
                const borderHex = cColor === 'green' ? '#22A06B' : cColor === 'red' ? '#C9372C' : cColor === 'orange' ? '#FF9800' : cColor === 'yellow' ? '#F5CD47' : '#5e6c84';
                
                cardEl.style.borderLeft = `4px solid ${borderHex}`;
                cardEl.style.padding = '12px 16px';
                cardEl.style.marginBottom = '8px';
                cardEl.style.cursor = 'pointer';
                cardEl.style.display = 'flex';
                cardEl.style.justifyContent = 'space-between';
                cardEl.style.alignItems = 'center';
                
                const nameContainer = document.createElement('div');
                nameContainer.style.display = 'flex';
                nameContainer.style.alignItems = 'center';
                
                const nameEl = document.createElement('div');
                nameEl.style.fontWeight = '600';
                nameEl.style.color = '#172b4d';
                nameEl.style.fontSize = '14px';
                nameEl.textContent = card.title || 'Untitled Client';
                nameContainer.appendChild(nameEl);
                
                let sentEmoji = '';
                const isSentimentModal = ['Green Clients', 'Yellow Clients', 'Orange Clients', 'Red Clients', 'Unassigned Clients'].includes(title);
                
                if (!isSentimentModal) {
                    if (cColor === 'green') sentEmoji = '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#43A047"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 15 Q12 19 16 15" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>';
                    else if (cColor === 'yellow') sentEmoji = '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#FDD835"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><line x1="8" y1="15" x2="16" y2="15" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>';
                    else if (cColor === 'orange') sentEmoji = '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#FF9800"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>';
                    else if (cColor === 'red') sentEmoji = '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#E53935"/><circle cx="8" cy="11" r="1.5" fill="#212121"/><circle cx="16" cy="11" r="1.5" fill="#212121"/><line x1="6" y1="8" x2="10" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><line x1="18" y1="8" x2="14" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>';
                }
                
                if (sentEmoji) {
                    const seEl = document.createElement('span');
                    seEl.style.marginLeft = '4px';
                    seEl.style.display = 'flex';
                    seEl.style.alignItems = 'center';
                    seEl.innerHTML = sentEmoji;
                    nameContainer.appendChild(seEl);
                }
                
                if (card.services && card.services.length > 0) {
                    const localEmojiMap = {
                        'Store': '🛍️',
                        'Paid Ads': '🚀',
                        'Social Media': '📱',
                        'SEO': '🔎',
                        'WA API': '💬',
                        'Website monitoring': '⚡',
                        'Marketplaces': '🛒'
                    };
                    const svcsEl = document.createElement('div');
                    svcsEl.style.display = 'flex';
                    svcsEl.style.marginLeft = '8px';
                    svcsEl.style.fontSize = '13px';
                    
                    let htmlStr = '';
                    card.services.forEach(svc => htmlStr += `<span style="margin-right:2px;" title="${svc}">${localEmojiMap[svc]||'🔧'}</span>`);
                    svcsEl.innerHTML = htmlStr;
                    nameContainer.appendChild(svcsEl);
                }
                
                const rightContainer = document.createElement('div');
                rightContainer.style.display = 'flex';
                rightContainer.style.alignItems = 'center';
                rightContainer.style.gap = '12px';
                
                if (card.dealValue || card.dain || (card.pipedriveData && card.pipedriveData.value)) {
                    const finEl = document.createElement('div');
                    finEl.style.display = 'flex';
                    finEl.style.alignItems = 'center';
                    finEl.style.gap = '8px';
                    
                    const dealVal = card.dealValue || (card.pipedriveData ? card.pipedriveData.value : null);
                    if (dealVal) {
                        const valEl = document.createElement('span');
                        valEl.style.color = '#00875A';
                        valEl.style.fontSize = '13px';
                        valEl.style.fontWeight = '700';
                        valEl.textContent = `SAR ${Number(dealVal).toLocaleString()}`;
                        finEl.appendChild(valEl);
                    }
                    if (card.dain) {
                        const dainEl = document.createElement('span');
                        dainEl.style.color = '#DC2626';
                        dainEl.style.fontSize = '12px';
                        dainEl.style.fontWeight = '700';
                        dainEl.style.background = '#FEE2E2';
                        dainEl.style.padding = '2px 6px';
                        dainEl.style.borderRadius = '4px';
                        dainEl.textContent = `دين: ${Number(card.dain).toLocaleString()}`;
                        finEl.appendChild(dainEl);
                    }
                    rightContainer.appendChild(finEl);
                }
                
                if (ageStr) {
                    const ageEl = document.createElement('span');
                    ageEl.style.fontSize = '12px';
                    ageEl.style.color = '#7A869A';
                    ageEl.style.display = 'flex';
                    ageEl.style.alignItems = 'center';
                    ageEl.style.gap = '4px';
                    ageEl.style.fontWeight = '600';
                    ageEl.style.marginLeft = '4px';
                    ageEl.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg> ${ageStr}`;
                    rightContainer.appendChild(ageEl);
                }
                
                const viewBtn = document.createElement('div');
                viewBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#5e6c84" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="opacity: 0.7; transition: opacity 0.2s;"><path d="M5 12h14M12 5l7 7-7 7"/></svg>';
                
                cardEl.onmouseenter = () => viewBtn.querySelector('svg').style.opacity = '1';
                cardEl.onmouseleave = () => viewBtn.querySelector('svg').style.opacity = '0.7';
                
                rightContainer.appendChild(viewBtn);
                
                cardEl.appendChild(nameContainer);
                cardEl.appendChild(rightContainer);
                
                if(cardEl) cardEl.onclick = () => {
                    serviceCardsModal.classList.remove('active');
                    const activeBoard = boards.find(b => b.id === activeBoardId);
                    if (activeBoard) {
                        activeBoard.isolateCardId = card.id;
                        saveState();
                        render();
                        setTimeout(() => {
                            const target = document.querySelector(`[data-card-id="${card.id}"]`);
                            if (target) {
                                target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
                                target.style.boxShadow = '0 0 0 3px #0c66e4, 0 8px 24px rgba(12, 102, 228, 0.4)';
                                target.style.transform = 'scale(1.02)';
                                target.style.transition = 'all 0.3s ease';
                            }
                        }, 100);
                    }
                };
                
                container.appendChild(cardEl);
            });
        }
    }
    
    if (serviceCardsModal) serviceCardsModal.classList.add('active');
}

const trelloTasksViewModal = document.getElementById('trelloTasksViewModal');
const closeTrelloTasksViewModal = document.getElementById('closeTrelloTasksViewModal');

if (closeTrelloTasksViewModal) {
    if(closeTrelloTasksViewModal) closeTrelloTasksViewModal.onclick = () => trelloTasksViewModal.classList.remove('active');
}

function openTrelloTasksViewModal(list) {
    const listTitle = document.getElementById('trelloTasksViewTitle');
    const container = document.getElementById('trelloTasksViewList');
    
    if (listTitle) listTitle.textContent = list.title || "Team Tasks";
    if (container) {
        container.innerHTML = '';
        
        const tasks = list.cards.filter(c => c.isTrelloTask);
        if (tasks.length === 0) {
            container.innerHTML = '<div style="padding: 20px; text-align: center; color: var(--secondary-color); font-size: 13px;">No tasks found here.</div>';
        } else {
            tasks.forEach(task => {
                const cardEl = document.createElement('div');
                cardEl.className = 'card';
                cardEl.style.borderLeft = '3px solid #5e6c84';
                cardEl.style.cursor = 'pointer';
                cardEl.style.marginBottom = '0';
                if(cardEl) cardEl.onclick = () => openTrelloCardDetailsModal(task.id, list.id);
                
                const titleEl = document.createElement('div');
                titleEl.className = 'card-title';
                titleEl.style.lineHeight = '1.4';
                titleEl.textContent = task.title;
                
                cardEl.appendChild(titleEl);
                container.appendChild(cardEl);
            });
        }
    }
    
    if (trelloTasksViewModal) trelloTasksViewModal.classList.add('active');
}

const clientHappinessMappingModal = document.getElementById('clientHappinessMappingModal');
const closeClientHappinessMappingModal = document.getElementById('closeClientHappinessMappingModal');
const clientHappinessSpawnDirection = document.getElementById('clientHappinessSpawnDirection');
const clientHappinessTargetPort = document.getElementById('clientHappinessTargetPort');
const generateClientHappinessTrackerBtn = document.getElementById('generateClientHappinessTrackerBtn');
const unlinkClientHappinessTrackerBtn = document.getElementById('unlinkClientHappinessTrackerBtn');

if (unlinkClientHappinessTrackerBtn) {
    unlinkClientHappinessTrackerBtn.onclick = () => {
        if (!pendingSourceList) return;
        const curBoard = boards.find(b => b.id === activeBoardId);
        if (!curBoard || !curBoard.connections) return;
        
        const existingConnIndex = curBoard.connections.findIndex(c => 
            c.source === pendingSourceList.id && curBoard.lists.find(l => l.id === c.target && l.isClientHappiness)
        );
        
        if (existingConnIndex !== -1) {
            const targetId = curBoard.connections[existingConnIndex].target;
            // Remove connection
            curBoard.connections.splice(existingConnIndex, 1);
            // Remove the tracker list itself
            curBoard.lists = curBoard.lists.filter(l => l.id !== targetId);
            
            saveState();
            clientHappinessMappingModal.classList.remove('active');
            render();
            showToast("Unlinked Client Happiness tracker");
        }
    };
}

if (closeClientHappinessMappingModal) {
    if(closeClientHappinessMappingModal) closeClientHappinessMappingModal.onclick = () => clientHappinessMappingModal.classList.remove('active');
}

if (generateClientHappinessTrackerBtn) {
    if(generateClientHappinessTrackerBtn) generateClientHappinessTrackerBtn.onclick = () => {
        if (!pendingSourceList) return;
        
        const spawnDir = clientHappinessSpawnDirection.value;
        const targetPort = clientHappinessTargetPort.value;
        const curBoard = boards.find(b => b.id === activeBoardId);
        
        let actualTargetPort = targetPort;
        if (actualTargetPort === 'auto') {
            const opp = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
            actualTargetPort = opp[spawnDir] || 'left';
        }
        
        let targetX = pendingSourceList.x || 0;
        let targetY = pendingSourceList.y || 80;
        
        if (spawnDir === 'right') targetX += 340;
        else if (spawnDir === 'left') targetX -= 340;
        else if (spawnDir === 'bottom') targetY += 200;
        else if (spawnDir === 'top') targetY -= 200;
        
        if (!curBoard.connections) curBoard.connections = [];
        const existingClientHappinessConn = curBoard.connections.find(c => 
            c.source === pendingSourceList.id && curBoard.lists.find(l => l.id === c.target && l.isClientHappiness)
        );
        
        if (existingClientHappinessConn) {
            // Update existing connection and list position
            existingClientHappinessConn.sourcePort = spawnDir;
            existingClientHappinessConn.targetPort = actualTargetPort;
            
            const targetList = curBoard.lists.find(l => l.id === existingClientHappinessConn.target);
            if (targetList) {
                targetList.x = targetX;
                targetList.y = targetY;
            }
            
            showToast("Updated Client Happiness tracker position!");
        } else {
            // Create new
            const newListId = 'list-' + Date.now();
            const newList = {
                id: newListId,
                title: 'Client Happiness',
                cards: [],
                x: targetX,
                y: targetY,
                theme: pendingSourceList.theme || 'default',
                isClientHappiness: true
            };
            
            curBoard.lists.push(newList);
            curBoard.connections.push({
                source: pendingSourceList.id,
                target: newListId,
                sourcePort: spawnDir,
                targetPort: actualTargetPort
            });
            showToast("Created a Client Happiness tracker!");
        }
        
        saveState();
        render();
        
        
        clientHappinessMappingModal.classList.remove('active');
    };
}

const moneySmellingMappingModal = document.getElementById('moneySmellingMappingModal');
const closeMoneySmellingMappingModal = document.getElementById('closeMoneySmellingMappingModal');
const moneySmellingSpawnDirection = document.getElementById('moneySmellingSpawnDirection');
const moneySmellingTargetPort = document.getElementById('moneySmellingTargetPort');
const generateMoneySmellingTrackerBtn = document.getElementById('generateMoneySmellingTrackerBtn');

if (closeMoneySmellingMappingModal) {
    if(closeMoneySmellingMappingModal) closeMoneySmellingMappingModal.onclick = () => moneySmellingMappingModal.classList.remove('active');
}

const newClientsMappingModal = document.getElementById('newClientsMappingModal');
const closeNewClientsMappingModal = document.getElementById('closeNewClientsMappingModal');
const newClientsSpawnDirection = document.getElementById('newClientsSpawnDirection');
const newClientsTargetPort = document.getElementById('newClientsTargetPort');
const generateNewClientsTrackerBtn = document.getElementById('generateNewClientsTrackerBtn');

if (closeNewClientsMappingModal) {
    if(closeNewClientsMappingModal) closeNewClientsMappingModal.onclick = () => newClientsMappingModal.classList.remove('active');
}

if (generateMoneySmellingTrackerBtn) {
    if(generateMoneySmellingTrackerBtn) generateMoneySmellingTrackerBtn.onclick = () => {
        if (!pendingSourceList) return;
        
        const spawnDir = moneySmellingSpawnDirection.value;
        const targetPort = moneySmellingTargetPort.value;
        const curBoard = boards.find(b => b.id === activeBoardId);
        
        let actualTargetPort = targetPort;
        if (actualTargetPort === 'auto') {
            const opp = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
            actualTargetPort = opp[spawnDir] || 'left';
        }
        
        let targetX = pendingSourceList.x || 0;
        let targetY = pendingSourceList.y || 80;
        
        if (spawnDir === 'right') targetX += 340;
        else if (spawnDir === 'left') targetX -= 340;
        else if (spawnDir === 'bottom') targetY += 200;
        else if (spawnDir === 'top') targetY -= 200;
        
        if (!curBoard.connections) curBoard.connections = [];
        const existingMoneySmellingConn = curBoard.connections.find(c => 
            c.source === pendingSourceList.id && curBoard.lists.find(l => l.id === c.target && l.isMoneySmelling)
        );
        
        if (existingMoneySmellingConn) {
            // Update existing connection and list position
            existingMoneySmellingConn.sourcePort = spawnDir;
            existingMoneySmellingConn.targetPort = actualTargetPort;
            
            const targetList = curBoard.lists.find(l => l.id === existingMoneySmellingConn.target);
            if (targetList) {
                targetList.x = targetX;
                targetList.y = targetY;
            }
            
            showToast("Updated Money Smelling tracker position!");
        } else {
            // Create new
            const newListId = 'list-' + Date.now();
            const newList = {
                id: newListId,
                title: 'Money Smelling',
                cards: [],
                x: targetX,
                y: targetY,
                theme: pendingSourceList.theme || 'default',
                isMoneySmelling: true
            };
            
            curBoard.lists.push(newList);
            curBoard.connections.push({
                source: pendingSourceList.id,
                target: newListId,
                sourcePort: spawnDir,
                targetPort: actualTargetPort
            });
            showToast("Created a Money Smelling tracker!");
        }
        
        saveState();
        render();
        
        moneySmellingMappingModal.classList.remove('active');
    };
}

if (generateNewClientsTrackerBtn) {
    if(generateNewClientsTrackerBtn) generateNewClientsTrackerBtn.onclick = () => {
        if (!pendingSourceList) return;
        
        const spawnDir = newClientsSpawnDirection.value;
        const targetPort = newClientsTargetPort.value;
        const curBoard = boards.find(b => b.id === activeBoardId);
        
        let actualTargetPort = targetPort;
        if (actualTargetPort === 'auto') {
            const opp = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
            actualTargetPort = opp[spawnDir] || 'left';
        }
        
        let targetX = pendingSourceList.x || 0;
        let targetY = pendingSourceList.y || 80;
        
        if (spawnDir === 'right') targetX += 340;
        else if (spawnDir === 'left') targetX -= 340;
        else if (spawnDir === 'bottom') targetY += 200;
        else if (spawnDir === 'top') targetY -= 200;
        
        if (!curBoard.connections) curBoard.connections = [];
        const existingNewClientsConn = curBoard.connections.find(c => 
            c.source === pendingSourceList.id && curBoard.lists.find(l => l.id === c.target && l.isNewClients)
        );
        
        if (existingNewClientsConn) {
            // Update existing connection and list position
            existingNewClientsConn.sourcePort = spawnDir;
            existingNewClientsConn.targetPort = actualTargetPort;
            
            const targetList = curBoard.lists.find(l => l.id === existingNewClientsConn.target);
            if (targetList) {
                targetList.x = targetX;
                targetList.y = targetY;
            }
            
            showToast("Updated New Clients tracker position!");
        } else {
            // Create new
            const newListId = 'list-' + Date.now();
            const newList = {
                id: newListId,
                title: 'New Clients',
                cards: [],
                x: targetX,
                y: targetY,
                theme: pendingSourceList.theme || 'default',
                isNewClients: true
            };
            
            curBoard.lists.push(newList);
            curBoard.connections.push({
                source: pendingSourceList.id,
                target: newListId,
                sourcePort: spawnDir,
                targetPort: actualTargetPort
            });
            showToast("Created a New Clients tracker!");
        }
        
        saveState();
        render();
        
        newClientsMappingModal.classList.remove('active');
    };
}

async function openTrelloTasksMappingModal(sourceList) {
    const curBoard = boards.find(b => b.id === activeBoardId);
    if (!trelloKey || !trelloToken || !curBoard) {
        showToast("Enter Trello Key and Token in settings first!");
        return;
    }
    
    pendingSourceList = sourceList;
    const boardSelect = document.getElementById('trelloTasksMappingBoardSelect');
    const listSelect = document.getElementById('trelloTasksMappingListSelect');
    
    try {
        const boardsRes = await fetch(`https://api.trello.com/1/members/me/boards?fields=name,url&key=${trelloKey}&token=${trelloToken}`);
        if(!boardsRes.ok) throw new Error("Failed");
        const tBoards = await boardsRes.json();
        
        if (boardSelect) {
            boardSelect.innerHTML = '<option value="">-- Choose a Board --</option>';
            tBoards.forEach(b => {
                const opt = document.createElement('option');
                opt.value = b.id;
                opt.textContent = b.name;
                boardSelect.appendChild(opt);
            });
            
            boardSelect.onchange = async () => {
                const selectedBoardId = boardSelect.value;
                if (!selectedBoardId) {
                    listSelect.innerHTML = '<option value="">Select a board first...</option>';
                    return;
                }
                
                listSelect.innerHTML = '<option value="">Loading lists...</option>';
                try {
                    const res = await fetch(`https://api.trello.com/1/boards/${selectedBoardId}/lists?key=${trelloKey}&token=${trelloToken}`);
                    if(!res.ok) throw new Error("Failed");
                    const tLists = await res.json();
                    
                    listSelect.innerHTML = '<option value="">-- Choose a List --</option>';
                    tLists.forEach(tl => {
                        const opt = document.createElement('option');
                        opt.value = tl.id;
                        opt.textContent = tl.name;
                        listSelect.appendChild(opt);
                    });
                } catch (err) {
                    listSelect.innerHTML = '<option value="">Failed to load lists</option>';
                    showToast("Failed to fetch Trello lists");
                }
            };
            
            if (tBoards.length > 0) {
                boardSelect.value = tBoards[0].id;
                boardSelect.dispatchEvent(new Event('change'));
            }
        }
        
        trelloTasksMappingModal.classList.add('active');
    } catch (err) {
        showToast("Failed to fetch Trello boards");
    }
}

if (generateTrelloTasksBtn) {
    if(generateTrelloTasksBtn) generateTrelloTasksBtn.onclick = () => {
        const activeBoard = boards.find(b => b.id === activeBoardId);
        const listSelect = document.getElementById('trelloTasksMappingListSelect');
        const boardSelect = document.getElementById('trelloTasksMappingBoardSelect');
        
        if (!listSelect || !listSelect.value) {
            showToast("Please select a Trello list!");
            return;
        }
        
        if (window.pendingTrelloTasksIndex === 2) {
            pendingSourceList.trelloTasks2ListId = listSelect.value;
            pendingSourceList.trelloTasks2BoardId = boardSelect.value;
        } else {
            pendingSourceList.trelloTasksListId = listSelect.value;
            pendingSourceList.trelloTasksBoardId = boardSelect.value;
        }
        pendingSourceList.trelloListId = null; 
        
        trelloTasksMappingModal.classList.remove('active');
        saveState();
        render();
        syncTrello(); // Trigger an immediate sync
    };
}

const pipedriveMappingModal = document.getElementById('pipedriveMappingModal');
const closePipedriveMappingModal = document.getElementById('closePipedriveMappingModal');
const pipedriveTrackerCheckboxes = document.getElementById('pipedriveTrackerCheckboxes');
const pipedriveSpawnDirection = document.getElementById('pipedriveSpawnDirection');
const generatePipedriveTrackersBtn = document.getElementById('generatePipedriveTrackersBtn');
const pipedriveSelectAllBtn = document.getElementById('pipedriveSelectAllBtn');

if (closePipedriveMappingModal) {
    if(closePipedriveMappingModal) closePipedriveMappingModal.onclick = () => pipedriveMappingModal.classList.remove('active');
}

if (pipedriveSelectAllBtn) {
    if(pipedriveSelectAllBtn) pipedriveSelectAllBtn.onclick = () => {
        const cbs = document.querySelectorAll('.pipedrive-tracker-cb');
        const allChecked = Array.from(cbs).every(cb => cb.checked);
        cbs.forEach(cb => cb.checked = !allChecked);
        pipedriveSelectAllBtn.textContent = allChecked ? 'Select All' : 'Deselect All';
    };
}

async function openPipedriveMappingGenerator(sourceList) {
    const curBoard = boards.find(b => b.id === activeBoardId);
    if (!pipedriveDomain || !pipedriveToken || !curBoard) {
        showToast("Connect Pipedrive API in settings first!");
        return;
    }
    
    pendingSourceList = sourceList;
    if (pipedriveSelectAllBtn) pipedriveSelectAllBtn.textContent = 'Select All';
    
    const existingConnections = (curBoard.connections || []).filter(c => c.source === sourceList.id);
    const existingTrackers = existingConnections.map(c => curBoard.lists.find(l => l.id === c.target)).filter(Boolean);
    const existingTrackerPipedriveIds = existingTrackers.map(l => l.pipedriveStageId).filter(Boolean);
    
    let preSelectedPipelineId = null;
    let preSelectedSourcePort = 'top';
    let preSelectedTargetPort = 'auto';

    if (existingTrackers.length > 0) {
        if (existingTrackers[0].pipedrivePipelineId) preSelectedPipelineId = existingTrackers[0].pipedrivePipelineId;
        if (existingConnections.length > 0) {
            preSelectedSourcePort = existingConnections[0].sourcePort || 'top';
            
            const opp = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
            if (existingConnections[0].targetPort !== opp[preSelectedSourcePort]) {
                preSelectedTargetPort = existingConnections[0].targetPort || 'auto';
            }
        }
    }
    
    pipedriveSpawnDirection.value = preSelectedSourcePort;
    const targetPortSelect = document.getElementById('pipedriveTargetPort');
    if (targetPortSelect) targetPortSelect.value = preSelectedTargetPort;

    const pipelineSelect = document.getElementById('pipedriveMappingPipelineSelect');
    
    try {
        const [resPipelines, resFields] = await Promise.all([
            fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/pipelines?api_token=${pipedriveToken}`),
            fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/dealFields?api_token=${pipedriveToken}`)
        ]);
        
        if(!resPipelines.ok) throw new Error("Failed to fetch pipelines");
        const payload = await resPipelines.json();
        const pPipelines = payload.data || [];

        const whatsappSelect = document.getElementById('pipedriveWhatsappFieldSelect');
        const qualSelect = document.getElementById('pipedriveQualificationFieldSelect');
        const noteSelect = document.getElementById('pipedriveNoteFieldSelect');
        if (resFields.ok) {
            const fPayload = await resFields.json();
            const rawFields = fPayload.data || [];
            const customFields = rawFields.filter(f => f.edit_flag === true || f.field_type === 'phone' || f.field_type === 'varchar' || f.field_type === 'text' || f.field_type === 'large text');
            
            if (whatsappSelect) {
                whatsappSelect.innerHTML = '<option value="">-- None (No Icon) --</option>';
            }
            if (qualSelect) {
                qualSelect.innerHTML = '<option value="">-- None --</option>';
            }
            if (noteSelect) {
                noteSelect.innerHTML = '<option value="">-- None --</option>';
            }
            
            customFields.forEach(f => {
                if (whatsappSelect) {
                    const wOpt = document.createElement('option');
                    wOpt.value = f.key;
                    wOpt.textContent = `${f.name} (${f.field_type})`;
                    if (curBoard.pipedriveWhatsappFieldKey === f.key) wOpt.selected = true;
                    whatsappSelect.appendChild(wOpt);
                }
                
                if (qualSelect) {
                    const qOpt = document.createElement('option');
                    qOpt.value = f.key;
                    qOpt.textContent = `${f.name} (${f.field_type})`;
                    if (curBoard.pipedriveQualificationFieldKey === f.key) qOpt.selected = true;
                    qualSelect.appendChild(qOpt);
                }
                
                if (noteSelect) {
                    const nOpt = document.createElement('option');
                    nOpt.value = f.key;
                    nOpt.textContent = `${f.name} (${f.field_type})`;
                    if (curBoard.pipedriveNoteFieldKey === f.key) nOpt.selected = true;
                    noteSelect.appendChild(nOpt);
                }
            });
        }
        
        if (pipelineSelect) {
            pipelineSelect.innerHTML = '<option value="">-- Choose a Pipeline --</option>';
            pPipelines.forEach(p => {
                const opt = document.createElement('option');
                opt.value = p.id;
                opt.textContent = p.name;
                
                if (preSelectedPipelineId) {
                    if (preSelectedPipelineId == p.id) opt.selected = true;
                } else if (curBoard.pipedrivePipelineId == p.id) {
                    opt.selected = true;
                }
                
                pipelineSelect.appendChild(opt);
            });
            
            const fetchStagesForPipeline = async (pipelineId) => {
                pipedriveTrackerCheckboxes.innerHTML = '<div style="padding:10px; font-size:13px; color:#5e6c84;">Loading stages...</div>';
                try {
                    const res = await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/stages?pipeline_id=${pipelineId}&api_token=${pipedriveToken}`);
                    if(!res.ok) throw new Error("Failed parameter");
                    const payload = await res.json();
                    const pStages = payload.data || [];
                    
                    pipedriveTrackerCheckboxes.innerHTML = '';
                    pStages.forEach(ps => {
                        const row = document.createElement('label');
                        row.style.display = 'flex';
                        row.style.alignItems = 'center';
                        row.style.padding = '10px 12px';
                        row.style.margin = '0 0 6px 0';
                        row.style.borderRadius = '6px';
                        row.style.background = '#ffffff';
                        row.style.border = '1px solid #dfe1e6';
                        row.style.cursor = 'pointer';
                        row.style.transition = 'all 0.2s ease';
                        row.onmouseenter = () => { row.style.boxShadow = '0 2px 4px rgba(9, 30, 66, 0.08)'; row.style.borderColor = 'var(--primary-color)'; };
                        row.onmouseleave = () => { row.style.boxShadow = 'none'; row.style.borderColor = '#dfe1e6'; };

                        const cb = document.createElement('input');
                        cb.type = 'checkbox';
                        cb.value = ps.id;
                        cb.className = 'pipedrive-tracker-cb';
                        cb.dataset.name = ps.name;
                        cb.style.cursor = 'pointer';
                        cb.style.margin = '0';
                        // Keep ID typing isolated safely with string casting checks
                        cb.checked = existingTrackerPipedriveIds.some(existingId => String(existingId) === String(ps.id));

                        const span = document.createElement('span');
                        span.textContent = ps.name;
                        span.style.marginLeft = '12px';
                        span.style.fontSize = '14px';
                        span.style.color = 'var(--text-color)';
                        span.style.fontWeight = '500';

                        row.appendChild(cb);
                        row.appendChild(span);
                        pipedriveTrackerCheckboxes.appendChild(row);
                    });
                } catch (err) {
                    showToast("Failed to fetch Pipedrive stages");
                    pipedriveTrackerCheckboxes.innerHTML = '';
                }
            };

            pipelineSelect.onchange = () => {
                const selectedPipelineId = pipelineSelect.value;
                if (selectedPipelineId) {
                    fetchStagesForPipeline(selectedPipelineId);
                } else {
                    pipedriveTrackerCheckboxes.innerHTML = '';
                }
            };
            
            if (pipelineSelect.value) {
                fetchStagesForPipeline(pipelineSelect.value);
            } else if (pPipelines.length > 0) {
                pipelineSelect.value = pPipelines[0].id;
                fetchStagesForPipeline(pPipelines[0].id);
            } else {
                pipedriveTrackerCheckboxes.innerHTML = '';
            }
        }
    } catch (err) {
        showToast("Failed to load Pipedrive API data.");
    }
    
    pipedriveMappingModal.classList.add('active');
}

if(generateTrelloTrackersBtn) {
    if(generateTrelloTrackersBtn) generateTrelloTrackersBtn.onclick = () => {
        try {
            const activeBoard = boards.find(b => b.id === activeBoardId);
            const premiumSelect = document.getElementById('trelloPremiumListSelect');
            const premiumListId = premiumSelect ? premiumSelect.value : null;

            let checkedList = Array.from(document.querySelectorAll('.trello-tracker-cb')).filter(cb => cb.checked);
            
            if (premiumListId && !checkedList.some(cb => cb.value === premiumListId)) {
                const premiumCb = document.querySelector(`.trello-tracker-cb[value="${premiumListId}"]`);
                if (premiumCb) checkedList.push(premiumCb);
            }

            const checkedTrelloIds = checkedList.map(cb => cb.value);
            
            if (!activeBoard.connections) activeBoard.connections = [];
            
            const existingConnections = activeBoard.connections.filter(c => c.source === pendingSourceList.id);
            const typeMatch = window.pendingTrackerType || 'trello';
            const existingTrackers = existingConnections.map(c => activeBoard.lists.find(l => l.id === c.target)).filter(l => Boolean(l) && (l.trackerType || 'trello') === typeMatch);
            const existingTrackerTrelloIds = existingTrackers.map(l => l.trelloListId).filter(Boolean);
            
            const toAdd = checkedList.filter(cb => !existingTrackerTrelloIds.includes(cb.value));
            const toRemoveIds = existingTrackers.filter(l => l.trelloListId && !checkedTrelloIds.includes(String(l.trelloListId))).map(l => l.id);
            
            if (toRemoveIds.length > 0) {
                activeBoard.lists = activeBoard.lists.filter(l => !toRemoveIds.includes(l.id));
                activeBoard.connections = activeBoard.connections.filter(c => !toRemoveIds.includes(c.source) && !toRemoveIds.includes(c.target));
            }
            
            const direction = trelloSpawnDirection.value;
            const spacing = 340; 
            const oppositePorts = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
            
            const boardSelect = document.getElementById('trelloMappingBoardSelect');
            const selectedBoardId = boardSelect ? boardSelect.value : null;

            const targetPortSelect = document.getElementById('trelloTargetPort');
            const targetPortValue = targetPortSelect && targetPortSelect.value !== 'auto' ? targetPortSelect.value : oppositePorts[direction];
            
            toAdd.forEach((inputCb) => {
                const targetTrackerType = window.pendingTrackerType || 'trello';
                
                const targetListId = 'list_' + Date.now() + Math.random().toString(36).substr(2, 5);
                activeBoard.lists.push({
                    id: targetListId,
                    title: inputCb.dataset.name,
                    x: 0,
                    y: 0,
                    cards: [],
                    trelloListId: inputCb.value,
                    trelloBoardId: selectedBoardId,
                    trackerType: targetTrackerType
                });
                
                activeBoard.connections.push({
                    source: pendingSourceList.id,
                    target: targetListId,
                    sourcePort: direction,
                    targetPort: targetPortValue
                });
            });
            
            const allActiveTrackers = activeBoard.lists.filter(l => 
                activeBoard.connections.some(c => c.source === pendingSourceList.id && c.target === l.id) &&
                l.trelloListId && 
                checkedTrelloIds.includes(l.trelloListId) &&
                (l.trackerType || 'trello') === typeMatch
            );
            
            if (premiumListId) {
                allActiveTrackers.forEach(l => {
                    if (l.trelloListId === premiumListId) {
                        l.isPremium = true;
                    } else {
                        delete l.isPremium;
                    }
                });

                allActiveTrackers.sort((a, b) => {
                    if (a.trelloListId === premiumListId) return 1;
                    if (b.trelloListId === premiumListId) return -1;
                    return 0;
                });
            } else {
                allActiveTrackers.forEach(l => delete l.isPremium);
            }
            
            if (allActiveTrackers.length > 0) {
                const preExistingCountForThisPort = activeBoard.connections.filter(c => 
                    c.source === pendingSourceList.id && 
                    c.sourcePort === direction &&
                    !allActiveTrackers.some(l => l.id === c.target)
                ).length;

                const typeRowOffset = typeMatch === 'ads' ? (pendingSourceList.adsOffsetY !== undefined ? pendingSourceList.adsOffsetY : 600) : 0;
                
                allActiveTrackers.forEach((list, index) => {
                    let nx = pendingSourceList.x;
                    let ny = pendingSourceList.y + typeRowOffset;
                    
                    const cascadeOffset = (index + preExistingCountForThisPort) * 40;
                    
                    if (direction === 'top') {
                        ny -= (400 + cascadeOffset);
                        nx += cascadeOffset;
                    } else if (direction === 'bottom') {
                        ny += (400 + cascadeOffset);
                        nx += cascadeOffset;
                    } else if (direction === 'left') {
                        nx -= (400 + cascadeOffset);
                        ny += cascadeOffset;
                    } else if (direction === 'right') {
                        nx += (400 + cascadeOffset);
                        ny += cascadeOffset;
                    }
                    
                    list.x = nx;
                    list.y = ny;
                    
                    const conn = activeBoard.connections.find(c => c.source === pendingSourceList.id && c.target === list.id);
                    if (conn) {
                        conn.sourcePort = direction;
                        conn.targetPort = targetPortValue;
                    }
                });
            }
            
            saveState();
            render();
            syncTrello();
            
            trelloMappingModal.classList.remove('active');
        } catch (e) {
            alert("JS Error: " + e.message);
        }
    };
}

if(generatePipedriveTrackersBtn) {
    if(generatePipedriveTrackersBtn) generatePipedriveTrackersBtn.onclick = () => {
        try {
            const activeBoard = boards.find(b => b.id === activeBoardId);
            const checkedList = Array.from(document.querySelectorAll('.pipedrive-tracker-cb')).filter(cb => cb.checked);
            const checkedPipedriveIds = checkedList.map(cb => cb.value);
            
            if (!activeBoard.connections) activeBoard.connections = [];
            
            const existingConnections = activeBoard.connections.filter(c => c.source === pendingSourceList.id);
            const existingTrackers = existingConnections.map(c => activeBoard.lists.find(l => l.id === c.target)).filter(Boolean);
            const existingTrackerPipedriveIds = existingTrackers.map(l => l.pipedriveStageId).filter(Boolean);
            
            const toAdd = checkedList.filter(cb => !existingTrackerPipedriveIds.some(id => String(id) === cb.value));
            const toRemoveIds = existingTrackers.filter(l => l.pipedriveStageId && !checkedPipedriveIds.includes(String(l.pipedriveStageId))).map(l => l.id);
            
            if (toRemoveIds.length > 0) {
                activeBoard.lists = activeBoard.lists.filter(l => !toRemoveIds.includes(l.id));
                activeBoard.connections = activeBoard.connections.filter(c => !toRemoveIds.includes(c.source) && !toRemoveIds.includes(c.target));
            }
            
            const direction = pipedriveSpawnDirection.value;
            const spacing = 340; 
            const oppositePorts = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
            
            const pipelineSelect = document.getElementById('pipedriveMappingPipelineSelect');
            const selectedPipelineId = pipelineSelect ? pipelineSelect.value : null;

            const whatsappSelect = document.getElementById('pipedriveWhatsappFieldSelect');
            if (whatsappSelect) {
                activeBoard.pipedriveWhatsappFieldKey = whatsappSelect.value;
            }

            const qualSelect = document.getElementById('pipedriveQualificationFieldSelect');
            if (qualSelect) {
                activeBoard.pipedriveQualificationFieldKey = qualSelect.value;
            }
            
            const noteSelect = document.getElementById('pipedriveNoteFieldSelect');
            if (noteSelect) {
                activeBoard.pipedriveNoteFieldKey = noteSelect.value;
            }
            
            if (checkedPipedriveIds.length > 0) {
                activeBoard.pipedriveFirstStageId = String(checkedPipedriveIds[0]);
            }

            const targetPortSelect = document.getElementById('pipedriveTargetPort');
            const targetPortValue = targetPortSelect && targetPortSelect.value !== 'auto' ? targetPortSelect.value : oppositePorts[direction];
            
            toAdd.forEach((inputCb) => {
                const newListId = 'list_' + Date.now() + Math.random().toString(36).substr(2, 5);
                activeBoard.lists.push({
                    id: newListId,
                    title: inputCb.dataset.name,
                    x: 0,
                    y: 0,
                    cards: [],
                    pipedriveStageId: inputCb.value,
                    pipedrivePipelineId: selectedPipelineId
                });
                
                activeBoard.connections.push({
                    source: pendingSourceList.id,
                    target: newListId,
                    sourcePort: direction,
                    targetPort: targetPortValue
                });
            });
            
            const allActiveTrackers = activeBoard.lists.filter(l => 
                activeBoard.connections.some(c => c.source === pendingSourceList.id && c.target === l.id) &&
                l.pipedriveStageId && 
                checkedPipedriveIds.includes(String(l.pipedriveStageId))
            );
            
            if (allActiveTrackers.length > 0) {
                allActiveTrackers.forEach((list, index) => {
                    let nx = pendingSourceList.x;
                    let ny = pendingSourceList.y;
                    
                    const cascadeOffset = index * 40;
                    
                    if (direction === 'top') {
                        ny -= (400 + cascadeOffset);
                        nx += cascadeOffset;
                    } else if (direction === 'bottom') {
                        ny += (400 + cascadeOffset);
                        nx += cascadeOffset;
                    } else if (direction === 'left') {
                        nx -= (400 + cascadeOffset);
                        ny += cascadeOffset;
                    } else if (direction === 'right') {
                        nx += (400 + cascadeOffset);
                        ny += cascadeOffset;
                    }
                    
                    list.x = nx;
                    list.y = ny;
                    
                    const conn = activeBoard.connections.find(c => c.source === pendingSourceList.id && c.target === list.id);
                    if (conn) {
                        conn.sourcePort = direction;
                        conn.targetPort = targetPortValue;
                    }
                });
            }
            
            saveState();
            render();
            syncPipedrive(); // We will write this shortly!
            
            pipedriveMappingModal.classList.remove('active');
        } catch (e) {
            alert("JS Error: " + e.message);
        }
    };
}

if (localStorage.getItem('nav_position') === 'right') topNavBar.classList.add('pos-right');
if(toggleNavPosBtn) toggleNavPosBtn.onclick = () => {
    topNavBar.classList.toggle('pos-right');
    localStorage.setItem('nav_position', topNavBar.classList.contains('pos-right') ? 'right' : 'center');
};

const navItems = document.querySelectorAll('.nav-item');
if (navItems.length >= 3) {
    // Planner button
    navItems[1].onclick = () => {
        const smBoard = boards.find(b => b.type === 'social_scheduler');
        if (smBoard) {
            activeBoardId = smBoard.id;
            saveState();
            render();
        } else {
            const openAddBtn = document.getElementById('openAddSocialBoardBtn');
            if (openAddBtn) openAddBtn.click();
        }
    };
    // Board button
    navItems[2].onclick = () => {
        const kBoard = boards.find(b => b.type === 'kanban' || b.type === 'timer');
        if (kBoard) {
            activeBoardId = kBoard.id;
            saveState();
            render();
        }
    };
}

const clockIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>`;
const stopwatchIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"></circle><polyline points="12 9 12 13 14 15"></polyline><line x1="12" y1="2" x2="12" y2="4"></line><line x1="8" y1="2" x2="16" y2="2"></line></svg>`;

function showToast(message) {
    toast.textContent = message;
    toast.classList.add('show');
    setTimeout(() => { toast.classList.remove('show'); }, 3000);
}

// Global functions
window.deleteBoard = function(boardId) {
    if (confirm("Are you sure you want to delete this entire workspace? All accounts and lists inside it will be lost!")) {
        boards = boards.filter(b => b.id !== boardId);
        if (boards.length > 0) activeBoardId = boards[0].id;
        else {
            boards = [{ id: 'board-' + Date.now(), title: 'Account', type: 'timer', cards: [] }];
            activeBoardId = boards[0].id;
        }
        saveState();
        render();
        showToast("Workspace deleted");
    }
};

window.switchBoard = function(boardId) {
    activeBoardId = boardId;
    saveState();
    render();
    switchBoardModal.classList.remove('active');
};

// Switch Boards Flow
if(openSwitchBoardsBtn) openSwitchBoardsBtn.onclick = () => {
    boardListMenu.innerHTML = '';
    boards.filter(b => b.type !== 'social_scheduler').forEach(b => {
        const item = document.createElement('div');
        item.className = 'board-menu-item' + (b.id === activeBoardId ? ' active' : '');
        
        let countText = b.type === 'kanban' ? `${b.lists.length} lists` : `${b.cards.length} accounts`;
        let tagColor = b.type === 'kanban' ? '#a855f7' : '#0c66e4';
        let bgTagColor = b.type === 'kanban' ? '#f3e8ff' : '#eff6ff';
        
        const leftWrap = document.createElement('div');
        leftWrap.style.display = 'flex';
        leftWrap.style.alignItems = 'center';

        const titleSpan = document.createElement('span');
        titleSpan.textContent = b.title;
        titleSpan.className = 'editable-board-title';
        titleSpan.style.margin = '0 6px 0 0';
        titleSpan.style.cursor = 'text';
        titleSpan.title = 'Click to rename';
        
        if(titleSpan) titleSpan.onclick = (e) => {
            e.stopPropagation();
            titleSpan.contentEditable = 'true';
            titleSpan.classList.add('editing');
            titleSpan.focus();
            
            if (document.caretRangeFromPoint) {
                const caret = document.caretRangeFromPoint(e.clientX, e.clientY);
                if (caret) {
                    const sel = window.getSelection();
                    sel.removeAllRanges();
                    sel.addRange(caret);
                }
            } else if (document.caretPositionFromPoint) {
                const pos = document.caretPositionFromPoint(e.clientX, e.clientY);
                if (pos) {
                    const sel = window.getSelection();
                    sel.collapse(pos.offsetNode, pos.offset);
                }
            }
        };
        
        titleSpan.onblur = () => {
            titleSpan.contentEditable = 'false';
            titleSpan.classList.remove('editing');
            const newTitle = titleSpan.textContent.trim();
            if (newTitle && newTitle !== b.title) {
                b.title = newTitle;
                saveState();
                render();
            } else {
                titleSpan.textContent = b.title;
            }
        };
        
        titleSpan.onkeydown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                titleSpan.blur();
            }
        };

        leftWrap.appendChild(titleSpan);

        const rightWrap = document.createElement('div');
        rightWrap.className = 'menu-right-wrap';

        const countSpan = document.createElement('span');
        countSpan.className = 'board-count-text';
        countSpan.textContent = countText;

        const dupBtn = document.createElement('button');
        dupBtn.className = 'icon-btn duplicate-board-btn';
        dupBtn.title = 'Duplicate Workspace';
        dupBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`;
        
        if(dupBtn) dupBtn.onclick = (e) => {
            e.stopPropagation();
            
            if (!confirm("Are you sure you want to duplicate this workspace?")) return;
            if (!confirm("Are you REALLY sure you want to clone the entire application structure?")) return;

            const newBoard = JSON.parse(JSON.stringify(b));
            newBoard.id = 'board-' + Date.now();
            newBoard.title = b.title + ' Copy';
            
            if (newBoard.type === 'kanban') {
                newBoard.lists.forEach(l => {
                    l.id = 'list-' + Math.random().toString(36).substr(2, 9);
                    l.cards.forEach(c => {
                        c.id = Date.now().toString() + Math.random().toString(36).substr(2, 9);
                    });
                });
            } else {
                newBoard.cards.forEach(c => {
                    c.id = Date.now().toString() + Math.random().toString(36).substr(2, 9);
                });
            }
            
            boards.push(newBoard);
            activeBoardId = newBoard.id;
            saveState();
            render();
            switchBoardModal.classList.remove('active');
            showToast("Workspace duplicated!");
        };

        const deleteBtn = document.createElement('button');
        deleteBtn.className = 'icon-btn delete-board-btn';
        deleteBtn.title = 'Delete Workspace';
        deleteBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`;
        
        if(deleteBtn) deleteBtn.onclick = (e) => {
            e.stopPropagation();
            if (typeof window.promptSecureDelete === 'function') {
                window.promptSecureDelete(b.id, b.title || 'هذه المساحة');
            }
        };

        rightWrap.appendChild(countSpan);
        rightWrap.appendChild(dupBtn);
        if (boards.length > 1) {
            rightWrap.appendChild(deleteBtn);
        }

        item.appendChild(leftWrap);
        item.appendChild(rightWrap);

        if(item) item.onclick = () => switchBoard(b.id);
        boardListMenu.appendChild(item);
    });
    
    // Append single unified Social Media App button if clients exist
    const socialBoards = boards.filter(b => b.type === 'social_scheduler');
    if (socialBoards.length > 0) {
        const item = document.createElement('div');
        const isActive = socialBoards.some(b => b.id === activeBoardId);
        item.className = 'board-menu-item' + (isActive ? ' active' : '');
        
        item.innerHTML = `
            <div style="display:flex; align-items:center;">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f97316" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:8px;"><circle cx="12" cy="12" r="10"></circle><polygon points="10 8 16 12 10 16 10 8"></polygon></svg>
                <span style="font-weight: 700; color: #1a202c;">Social Media App</span>
            </div>
            <div class="menu-right-wrap">
                <span class="board-count-text">${socialBoards.length} clients</span>
            </div>
        `;
        
        if(item) item.onclick = () => switchBoard(socialBoards[0].id);
        item.style.borderTop = '1px dashed #e2e8f0';
        item.style.marginTop = '4px';
        
        boardListMenu.appendChild(item);
    }

    switchBoardModal.classList.add('active');
};
if(closeSwitchBoardModal) closeSwitchBoardModal.onclick = () => switchBoardModal.classList.remove('active');

const exportBackupBtn = document.getElementById('exportBackupBtn');
if (exportBackupBtn) {
    if(exportBackupBtn) exportBackupBtn.onclick = () => {
        const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(boards, null, 2));
        const dlAnchor = document.createElement('a');
        dlAnchor.setAttribute("href", dataStr);
        dlAnchor.setAttribute("download", "workspace_backup_" + new Date().toISOString().split('T')[0] + ".json");
        document.body.appendChild(dlAnchor);
        dlAnchor.click();
        dlAnchor.remove();
        showToast("Backup exported successfully!");
    };
}

const importBackupFile = document.getElementById('importBackupFile');
if (importBackupFile) {
    importBackupFile.onchange = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        
        if (!confirm("Are you sure you want to import this workspace? This will OVERWRITE your current data!")) {
            importBackupFile.value = '';
            return;
        }

        const reader = new FileReader();
        reader.onload = (event) => {
            try {
                const importedData = JSON.parse(event.target.result);
                if (Array.isArray(importedData)) {
                    boards = importedData;
                    if (boards.length > 0) activeBoardId = boards[0].id;
                    saveState();
                    render();
                    showToast("Workspace imported successfully!");
                    switchBoardModal.classList.remove('active');
                } else {
                    alert("Invalid backup file: Please provide a valid workspace backup.");
                }
            } catch (err) {
                alert("Failed to read backup file. It might be corrupted.");
            }
        };
        reader.readAsText(file);
        importBackupFile.value = ''; // Reset to allow importing the same file again
    };
}

if (openAddTimerBoardBtn) {
    if(openAddTimerBoardBtn) openAddTimerBoardBtn.onclick = () => {
        switchBoardModal.classList.remove('active');
        newBoardTitle.value = '';
        pendingNewBoardType = 'timer';
        document.querySelector('#addBoardModal h3').textContent = 'Create Timer App';
        addBoardModal.classList.add('active');
        setTimeout(() => newBoardTitle.focus(), 50);
    };
}
if (openAddKanbanBoardBtn) {
    if(openAddKanbanBoardBtn) openAddKanbanBoardBtn.onclick = () => {
        switchBoardModal.classList.remove('active');
        newBoardTitle.value = '';
        pendingNewBoardType = 'kanban';
        document.querySelector('#addBoardModal h3').textContent = 'Create Kanban App';
        addBoardModal.classList.add('active');
        setTimeout(() => newBoardTitle.focus(), 50);
    };
}
if (openAddSocialBoardBtn) {
    if(openAddSocialBoardBtn) openAddSocialBoardBtn.onclick = () => {
        switchBoardModal.classList.remove('active');
        const smCount = boards.filter(b => b.type === 'social_scheduler').length;
        newBoardTitle.value = 'Client ' + (smCount + 1);
        pendingNewBoardType = 'social_scheduler';
        document.querySelector('#addBoardModal h3').textContent = 'Create Social Media Scheduler';
        addBoardModal.classList.add('active');
        setTimeout(() => newBoardTitle.focus(), 50);
    };
}
if(closeAddBoardModal) closeAddBoardModal.onclick = () => addBoardModal.classList.remove('active');
if(confirmAddBoardBtn) confirmAddBoardBtn.onclick = () => {
    const title = newBoardTitle.value.trim();
    if (title) {
        newBoardTitle.blur();
        const newBoard = { id: 'board-' + Date.now(), title: title, type: pendingNewBoardType };
        if (pendingNewBoardType === 'kanban') newBoard.lists = [];
        else newBoard.cards = [];
        
        boards.push(newBoard);
        activeBoardId = newBoard.id;
        saveState();
        render();
        addBoardModal.classList.remove('active');
        showToast("Workspace created!");
    }
};
newBoardTitle.onkeydown = (e) => { if (e.key === 'Enter') confirmAddBoardBtn.click(); };

function render() {
    if (isGlobalDragging) return;
    // While the White Screen is open the heavy board is hidden: skip redrawing it (keeps the White Screen fast)
    if (document.body && document.body.classList.contains('ws-open')) {
        window.__renderPendingWhileWhite = true;
        return;
    }
    const activeEl = document.activeElement;
    if (activeEl) {
        const tag = activeEl.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || activeEl.isContentEditable) {
            return;
        }
    }

    const openMenus = document.querySelectorAll('.list-options-menu');
    for (let i = 0; i < openMenus.length; i++) {
        if (openMenus[i].style.display === 'block') {
            return;
        }
    }

    window.listScrolls = window.listScrolls || {};
    window.lastDOMPositions = {};
    document.querySelectorAll('.kanban-list').forEach(listEl => {
        const id = listEl.dataset.id;
        if (id) {
            const cardList = listEl.querySelector('.card-list');
            if (cardList) window.listScrolls[id] = cardList.scrollTop;
            window.lastDOMPositions[id] = { left: listEl.style.left, top: listEl.style.top, zIndex: listEl.style.zIndex };
        }
    });

    // Task cards already on screen should not replay their fade-in on a re-render (that was the flash).
    const shownTaskIds = new Set();
    appContainer.querySelectorAll('.trello-task-card:not(.collapsed), .trello-task2-card:not(.collapsed)').forEach(el => {
        if (el.dataset.cardId) shownTaskIds.add(el.dataset.cardId);
    });

    appContainer.innerHTML = '';
    const activeBoard = boards.find(b => b.id === activeBoardId);
    if (!activeBoard) return;
    
    document.title = `${activeBoard.title} | ${activeBoard.type === 'kanban' ? 'Managing' : activeBoard.type === 'social_scheduler' ? 'Social Scheduler' : 'AI Accounts Timer'}`;

    if (activeBoard.type === 'kanban') {
        appContainer.classList.remove('social-scheduler-view');
        appContainer.classList.add('managing-view');
        renderKanbanApp(activeBoard);
        if (shownTaskIds.size) {
            appContainer.querySelectorAll('.trello-task-card, .trello-task2-card').forEach(el => {
                if (shownTaskIds.has(el.dataset.cardId)) el.style.animation = 'none';
            });
        }
        
        // Force hardware-accelerated CSS paint to commit initial cached DOM positions
        appContainer.offsetHeight;
        
        // Execute dynamic geometry algorithms
        if (window.applySmartPacking) {
            const layoutModified = window.applySmartPacking(activeBoard);
            if (layoutModified) saveState();
        }
        
        // Push final mathematical coordinates to trigger native CSS zero-latency gliding
        activeBoard.lists.forEach(list => {
            const domNode = document.querySelector(`.kanban-list[data-id="${list.id}"]`);
            if (domNode) {
                if (domNode.classList.contains('hidden-list') && domNode.dataset.targetX) {
                    domNode.style.left = domNode.dataset.targetX + 'px';
                    domNode.style.top = domNode.dataset.targetY + 'px';
                } else {
                    domNode.style.left = list.x + 'px';
                    domNode.style.top = list.y + 'px';
                }
            }
        });
    } else {
        appContainer.classList.remove('managing-view');
        appContainer.classList.remove('social-scheduler-view');
        renderTimerApp(activeBoard);
    }
    
    // Clear global animation flags after render sequence wraps
    window.isFilterFadingIn = false;
}

window.toggleSentimentFilter = function(listId, type, color) {
    if (typeof boards === 'undefined' || typeof activeBoardId === 'undefined') return;
    const activeBoard = boards.find(b => b.id === activeBoardId);
    if (!activeBoard) return;

    if (!activeBoard.sentimentFilters) activeBoard.sentimentFilters = {};
    const key = `${listId}_${type}`;
    if (color === null || activeBoard.sentimentFilters[key] === color) {
        delete activeBoard.sentimentFilters[key];
    } else {
        activeBoard.sentimentFilters[key] = color;
    }
    
    // Animate transition and instantly update state
    window.isFilterFadingIn = true;
    
    const targetedList = activeBoard.lists.find(l => l.id === listId);
    if (targetedList && targetedList.collapsedEdges) {
        // Automatically un-collapse any pipeline edges (the Gold Boxes) hiding downstream lists of this filter type
        targetedList.collapsedEdges = targetedList.collapsedEdges.filter(edgeStr => !edgeStr.endsWith(`:${type}`));
    }
    
    saveState();
    updateAllTrackersSummaries(activeBoard);
    render();
    
    // Ensure connecting svg leader lines flow properly over the newly hidden layout DOM objects 
    if (typeof updateConnections === 'function') {
        setTimeout(updateConnections, 50);
        setTimeout(updateConnections, 360);
    }
};

function updateAllTrackersSummaries(activeBoard) {
    if (!activeBoard || !activeBoard.lists) return;
    activeBoard.lists.forEach(list => {
        const hasOutgoing = activeBoard.connections && activeBoard.connections.some(c => c.source === list.id);
        const isAdsTracker = list.trackerType === 'ads' || list.trackerType === 'ads2';
        const isTrelloTracker = (list.trelloListId || list.trelloBoardId || ( (list.trelloTasksListId || list.trelloTasks2ListId) && (!list.title || list.title.toLowerCase() !== 'me') )) && list.trackerType !== 'ads' && list.trackerType !== 'ads2' && !list.isClientHappiness && !list.isMoneySmelling;

        if (hasOutgoing || isAdsTracker || isTrelloTracker) {
            let allDescendants = new Set();
            const getSubs = (sId) => {
                activeBoard.connections.forEach(c => {
                    if(c.source === sId && !allDescendants.has(c.target)){
                        allDescendants.add(c.target);
                        getSubs(c.target);
                    }
                });
            };
            getSubs(list.id);

            // Removed: Do not track its own cards in the tracker summary hub, 
            // as this confuses users when the hub also contains tasks that aren't part of the core tracker logic.
            // allDescendants.add(list.id);

            if (allDescendants.size > 0) {
                const summaryEl = document.querySelector(`.kanban-list[data-id="${list.id}"] .downstream-trackers-summary`);
                if (!summaryEl) return;
                
                let pdLeafNodes = Array.from(allDescendants).filter(tid => {
                    const l = activeBoard.lists.find(ll => ll.id === tid);
                    const isLeaf = !activeBoard.connections.some(c => c.source === tid);
                    const isDirectChild = activeBoard.connections.some(c => c.source === list.id && c.target === tid);
                    return l && l.pipedriveStageId && isLeaf && isDirectChild;
                });
                
                if (pdLeafNodes.length > 0) {
                    const lastPipeId = pdLeafNodes[pdLeafNodes.length - 1];
                    let greenCount = 0; let redCount = 0; let normalCount = 0;
                    
                    const l = activeBoard.lists.find(ll => ll.id === lastPipeId);
                    if (l && l.cards) {
                        l.cards.forEach(c => {
                            if (c.isPipedrive) {
                                if (c.color === 'green') greenCount++;
                                else if (c.color === 'red') redCount++;
                                else normalCount++;
                            }
                        });
                    }
                    
                    let htmlStr = '';
                    if (redCount > 0) htmlStr += `<div style="display:flex; align-items:center; background:rgba(201,55,44,0.15); color:#c9372c; padding:4px 8px; border-radius:6px; box-shadow: 0 1px 2px rgba(0,0,0,0.05); gap:4px;">🔥 ${redCount}</div>`;
                    if (greenCount > 0) htmlStr += `<div style="display:flex; align-items:center; background:rgba(34,160,107,0.15); color:#1f845a; padding:4px 8px; border-radius:6px; box-shadow: 0 1px 2px rgba(0,0,0,0.05); gap:4px;">✅ ${greenCount}</div>`;
                    if (normalCount > 0) htmlStr += `<div style="display:flex; align-items:center; background:rgba(9,30,66,0.06); color:#5E6C84; padding:4px 8px; border-radius:6px; box-shadow: 0 1px 2px rgba(0,0,0,0.05); gap:4px;">⚪ ${normalCount}</div>`;
                    
                    if (!htmlStr) htmlStr = `<div style="display:flex; align-items:center; background:rgba(9,30,66,0.06); color:#5E6C84; padding:4px 8px; border-radius:6px; box-shadow: 0 1px 2px rgba(0,0,0,0.05); gap:4px;">⚪ 0</div>`;
                    const pdLogo = `<div draggable="true" ondragstart="event.dataTransfer.setData('application/x-transfer-pd', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="display:inline-flex; align-items:center; justify-content:center; background:#2a2f35; color:#fff; width:24px; height:24px; border-radius:6px; font-weight:800; font-size:14px; font-family:system-ui,-apple-system,sans-serif; margin-bottom:4px; box-shadow: 0 1px 2px rgba(0,0,0,0.1); cursor:grab;" title="Drag to transfer Pipedrive Integration">P</div>`;
                    summaryEl.innerHTML = `<div style="display:flex; flex-direction:column; gap:4px; font-size: 12px; font-weight: 600;">${pdLogo}<div style="display:flex; align-items:center; gap: 8px;">${htmlStr}</div></div>`;
                } else if (list.trackerType === 'ads' || list.trackerType === 'ads2' || list.trackerType === 'trelloSpeech' || list.trackerType === 'trello3' || list.trelloListId || list.trelloBoardId || ( (list.trelloTasksListId || list.trelloTasks2ListId) && (!list.title || list.title.toLowerCase() !== 'me') )) {
                    let hasTrello = false;
                    let hasAds = false;
                    let hasAds2 = false;
                    let hasTs = false;
                    let hasT3 = false;
                    let hasCH = false;
                    let hasMS = false;
                    let hasNC = false;
                    let tCards = 0; let tCol = { green: 0, yellow: 0, orange: 0, red: 0, default: 0 };
                    let aCards = 0; let aCol = { green: 0, yellow: 0, orange: 0, red: 0, default: 0 };
                    let a2Cards = 0; let a2Col = { green: 0, yellow: 0, orange: 0, red: 0, default: 0 };
                    let tsCards = 0; let tsCol = { green: 0, yellow: 0, orange: 0, red: 0, default: 0 };
                    let t3Cards = 0; let t3Col = { green: 0, yellow: 0, orange: 0, red: 0, default: 0 };
                    let chCol = { green: 0, yellow: 0, orange: 0, red: 0, default: 0 };
                    let msCol = { green: 0, yellow: 0, orange: 0, red: 0, default: 0 };
                    let ncCol = { green: 0, yellow: 0, orange: 0, red: 0, default: 0 };
                    
                    allDescendants.forEach(tid => {
                        const tList = activeBoard.lists.find(l => l.id === tid);
                        if (tList && tList.cards && (!tList.isPremium || tList.trackerType === 'trello3')) {
                            const isAds = tList.trackerType === 'ads';
                            const isAds2 = tList.trackerType === 'ads2';
                            const isTs = tList.trackerType === 'trelloSpeech';
                            const isT3 = tList.trackerType === 'trello3';
                            const isCH = tList.isClientHappiness;
                            const isMS = tList.isMoneySmelling;
                            const isNC = tList.isNewClients;
                            
                            if (isAds) hasAds = true;
                            else if (isAds2) hasAds2 = true;
                            else if (isTs) hasTs = true;
                            else if (isT3) hasT3 = true;
                            else if (isCH) hasCH = true;
                            else if (isMS) hasMS = true;
                            else if (isNC) hasNC = true;
                            else hasTrello = true;
                            
                            tList.cards.forEach(c => {
                                if (c.id && (c.id.length === 24 || String(c.id).startsWith('pd_'))) {
                                    const msColValue = (activeBoard.cardColors && activeBoard.cardColors[c.id]) ? activeBoard.cardColors[c.id] : 'default';
                                    const chColValue = (activeBoard.clientHappinessData && activeBoard.clientHappinessData[c.id]) ? activeBoard.clientHappinessData[c.id] : 'default';
                                    
                                    if (isAds) {
                                        aCards++; aCol[msColValue]++;
                                    } else if (isAds2) {
                                        a2Cards++; a2Col[msColValue]++;
                                    } else if (isTs) {
                                        tsCards++; tsCol[msColValue]++;
                                    } else if (isT3) {
                                        t3Cards++; t3Col[msColValue]++;
                                    } else {
                                        tCards++;
                                        if (isCH) chCol[chColValue]++;
                                        else if (isMS) msCol[msColValue]++;
                                        else if (isNC) ncCol[msColValue]++;
                                        else tCol[msColValue]++;
                                    }
                                }
                            });
                        }
                    });

                    const buildTally = (counts, pId, type) => {
                        let h = '';
                        const getStyle = (color) => {
                            const key = `${pId}_${type}`;
                            const isActive = activeBoard.sentimentFilters && activeBoard.sentimentFilters[key] === color;
                            return isActive ? 'box-shadow: 0 0 0 2px currentColor; cursor:pointer;' : 'cursor:pointer; opacity:0.85;';
                        };
                        const getClick = (color) => `data-clicker="true" data-pid="${pId}" data-ptype="${type}" data-pcolor="${color}"`;

                        const isMoneyOrNc = type === 'moneySmelling' || type === 'newClients';
                        const svgs = {
                            green: isMoneyOrNc ? '<span style="font-size:14px;line-height:1;margin-top:1px;">🔥</span>' : '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#43A047"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 15 Q12 19 16 15" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>',
                            yellow: isMoneyOrNc ? '<span style="font-size:14px;line-height:1;margin-top:1px;">☀️</span>' : '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#FDD835"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><line x1="8" y1="15" x2="16" y2="15" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>',
                            orange: isMoneyOrNc ? '<span style="font-size:14px;line-height:1;margin-top:1px;">⛅</span>' : '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#FF9800"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>',
                            red: isMoneyOrNc ? '<span style="font-size:14px;line-height:1;margin-top:1px;">❄️</span>' : '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#E53935"/><circle cx="8" cy="11" r="1.5" fill="#212121"/><circle cx="16" cy="11" r="1.5" fill="#212121"/><line x1="6" y1="8" x2="10" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><line x1="18" y1="8" x2="14" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>',
                            default: '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.5" fill="none" stroke="#8c9bab" stroke-width="2.5"/></svg>'
                        };

                        if (counts.green > 0) h += `<div ${getClick('green')} style="display:flex;align-items:center;background:rgba(34,160,107,0.15);color:#1f845a;padding:2px 6px;border-radius:4px;gap:4px;${getStyle('green')}"><span style="display:flex;">${svgs.green}</span>${counts.green}</div>`;
                        if (counts.yellow > 0) h += `<div ${getClick('yellow')} style="display:flex;align-items:center;background:rgba(245,205,71,0.2);color:#b38600;padding:2px 6px;border-radius:4px;gap:4px;${getStyle('yellow')}"><span style="display:flex;">${svgs.yellow}</span>${counts.yellow}</div>`;
                        if (counts.orange > 0) h += `<div ${getClick('orange')} style="display:flex;align-items:center;background:rgba(255,152,0,0.15);color:#e65100;padding:2px 6px;border-radius:4px;gap:4px;${getStyle('orange')}"><span style="display:flex;">${svgs.orange}</span>${counts.orange}</div>`;
                        if (counts.red > 0) h += `<div ${getClick('red')} style="display:flex;align-items:center;background:rgba(201,55,44,0.15);color:#c9372c;padding:2px 6px;border-radius:4px;gap:4px;${getStyle('red')}"><span style="display:flex;">${svgs.red}</span>${counts.red}</div>`;
                        if (counts.default > 0) h += `<div ${getClick('default')} style="display:flex;align-items:center;background:rgba(9,30,66,0.04);color:#6b778c;padding:2px 6px;border-radius:4px;gap:4px;${getStyle('default')}"><span style="display:flex;">${svgs.default}</span>${counts.default}</div>`;
                        return h;
                    };

                    let finalHtml = `<div style="display:flex; flex-direction:column; gap:6px;">`;
                    
                    const chHtml = hasCH ? buildTally(chCol, list.id, 'clientHappiness') : '';
                    const msHtml = hasMS ? buildTally(msCol, list.id, 'moneySmelling') : '';
                    const ncHtml = hasNC ? buildTally(ncCol, list.id, 'newClients') : '';
                    const tHtml = hasTrello ? buildTally(tCol, list.id, 'trello') : '';
                    
                    if (tCards > 0 || chHtml !== '' || msHtml !== '' || ncHtml !== '' || tHtml !== '') {
                        const tText = tCards === 1 ? '1 Card' : `${tCards} Cards`;
                        finalHtml += `
                            <div style="display:flex; align-items:center; gap: 8px; font-size: 12px; font-weight: 600;">
                                ${tCards > 0 ? `
                                <div data-clicker="true" data-pid="${list.id}" data-ptype="trello" data-pcolor="null" style="display:flex; align-items:center; gap: 4px; background: rgba(12, 102, 228, 0.08); color: #0c66e4; padding: 4px 10px; border-radius: 6px; cursor:pointer;">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><g stroke-width="1.8"><circle cx="10" cy="10" r="9.5"></circle><line x1="16.7" y1="16.7" x2="22.5" y2="22.5"></line></g><g transform="translate(10, 10) scale(0.65) translate(-12, -12)" stroke-width="2.77"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"></path><circle cx="12" cy="12" r="3"></circle></g></svg>
                                    <span>${tText}</span>
                                </div>` : ''}
                                ${chHtml !== '' ? `<div style="display:flex; gap:6px;">${chHtml}</div>` : ''}
                                ${msHtml !== '' ? `<div style="display:flex; gap:6px;">${msHtml}</div>` : ''}
                                ${ncHtml !== '' ? `<div style="display:flex; gap:6px;">${ncHtml}</div>` : ''}
                                ${tHtml !== '' ? `<div style="display:flex; gap:6px;">${tHtml}</div>` : ''}
                            </div>
                        `;
                    }
                    
                    if (hasTs && tsCards > 0) {
                        const tsText = tsCards === 1 ? '1 Task' : `${tsCards} Tasks`;
                        finalHtml += `
                            <div style="display:flex; align-items:center; gap: 8px; font-size: 12px; font-weight: 600;">
                                <div data-clicker="true" data-pid="${list.id}" data-ptype="trelloSpeech" data-pcolor="null" style="display:flex; align-items:center; gap: 4px; background: rgba(156, 39, 176, 0.15); color: #7B1FA2; padding: 4px 10px; border-radius: 6px; cursor:pointer;">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="6" x2="12" y2="18"></line><line x1="6" y1="6" x2="18" y2="6"></line></svg>
                                    <span>${tsText}</span>
                                </div>
                                ${buildTally(tsCol, list.id, 'trelloSpeech') !== '' ? `<div style="display:flex; gap:6px;">${buildTally(tsCol, list.id, 'trelloSpeech')}</div>` : ''}
                            </div>
                        `;
                    }
                    
                    if (hasT3 && t3Cards > 0) {
                        const t3Text = t3Cards === 1 ? '1 Card' : `${t3Cards} Cards`;
                        finalHtml += `
                            <div style="display:flex; align-items:center; gap: 8px; font-size: 12px; font-weight: 600;">
                                <div data-clicker="true" data-pid="${list.id}" data-ptype="trello3" data-pcolor="null" style="display:flex; align-items:center; gap: 4px; background: rgba(0, 188, 212, 0.15); color: #00838F; padding: 4px 10px; border-radius: 6px; cursor:pointer;">
                                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><g stroke-width="1.8"><circle cx="10" cy="10" r="9.5"></circle><line x1="16.7" y1="16.7" x2="22.5" y2="22.5"></line></g><g transform="translate(10, 10) scale(0.65) translate(-12, -12)" stroke-width="2.77"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"></path><circle cx="12" cy="12" r="3"></circle></g></svg>
                                    <span>${t3Text}</span>
                                </div>
                                ${buildTally(t3Col, list.id, 'trello3') !== '' ? `<div style="display:flex; gap:6px;">${buildTally(t3Col, list.id, 'trello3')}</div>` : ''}
                            </div>
                        `;
                    }
                    
                    if (hasAds && aCards > 0) {
                        const aText = aCards === 1 ? '1 Ad' : `${aCards} Ads`;
                        finalHtml += `
                            <div style="display:flex; align-items:center; gap: 8px; font-size: 12px; font-weight: 600;">
                                <div data-clicker="true" data-pid="${list.id}" data-ptype="ads" data-pcolor="null" style="display:flex; align-items:center; gap: 4px; background: rgba(0, 188, 212, 0.15); color: #00838F; padding: 4px 10px; border-radius: 6px; cursor:pointer;">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"></polyline><polyline points="16 7 22 7 22 13"></polyline></svg>
                                    <span>${aText}</span>
                                </div>
                                ${buildTally(aCol, list.id, 'ads') !== '' ? `<div style="display:flex; gap:6px;">${buildTally(aCol, list.id, 'ads')}</div>` : ''}
                            </div>
                        `;
                    }
                    
                    if (hasAds2 && a2Cards > 0) {
                        const aText = a2Cards === 1 ? '1 Ad' : `${a2Cards} Ads`;
                        finalHtml += `
                            <div style="display:flex; align-items:center; gap: 8px; font-size: 12px; font-weight: 600;">
                                <div data-clicker="true" data-pid="${list.id}" data-ptype="ads2" data-pcolor="null" style="display:flex; align-items:center; gap: 4px; background: rgba(0, 188, 212, 0.15); color: #00838F; padding: 4px 10px; border-radius: 6px; cursor:pointer;">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"></polyline><polyline points="16 7 22 7 22 13"></polyline></svg>
                                    <span>${aText} (2)</span>
                                </div>
                                ${buildTally(a2Col, list.id, 'ads2') !== '' ? `<div style="display:flex; gap:6px;">${buildTally(a2Col, list.id, 'ads2')}</div>` : ''}
                            </div>
                        `;
                    }
                    
                    finalHtml += `</div>`;

                    const summaryEl = document.querySelector(`.kanban-list[data-id="${list.id}"] .downstream-trackers-summary`);
                    if (summaryEl) {
                        summaryEl.innerHTML = finalHtml;
                        
                        summaryEl.querySelectorAll('[data-clicker="true"]').forEach(el => {
                            if(el) el.onclick = () => {
                                if (typeof window.toggleSentimentFilter === 'function') {
                                    window.toggleSentimentFilter(el.dataset.pid, el.dataset.ptype, el.dataset.pcolor === 'null' ? null : el.dataset.pcolor);
                                }
                            };
                        });
                    }
                }
            }
        }
    });
}

let animatingOutIds = new Set();
let animatingOrigins = {};
function renderKanbanApp(activeBoard) {
    document.body.style.background = '';
    appContainer.style.padding = '';
    if (!activeBoard.camera) activeBoard.camera = { x: 0, y: 0, z: 1 };

    const canvas = document.createElement('div');
    canvas.className = 'board-canvas';
    canvas.id = 'ui-board-canvas';
    canvas.style.backgroundPosition = `${activeBoard.camera.x}px ${activeBoard.camera.y}px`;

    const canvasContent = document.createElement('div');
    canvasContent.className = 'canvas-content';
    canvasContent.style.position = 'absolute';
    canvasContent.style.top = '0';
    canvasContent.style.left = '0';
    canvasContent.style.width = '100%';
    canvasContent.style.height = '100%';
    canvasContent.style.transformOrigin = '0 0';
    canvasContent.style.transform = `translate(${activeBoard.camera.x}px, ${activeBoard.camera.y}px) scale(${activeBoard.camera.z})`;
    canvas.appendChild(canvasContent);

    const svgLayer = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svgLayer.className = 'connections-layer';
    svgLayer.setAttribute('width', '100%');
    svgLayer.setAttribute('height', '100%');
    svgLayer.setAttribute('style', 'position:absolute; top:0; left:0; width:100%; height:100%; pointer-events:none; z-index:1; overflow:visible;');
    canvasContent.appendChild(svgLayer);

    const getPortInfo = (listEl, edge, isTarget = false, offsetPx = 0) => {
        let px = parseInt(listEl.style.left);
        let py = parseInt(listEl.style.top);
        let nx = 0, ny = 0;
        const padding = isTarget ? 16 : 8;
        
        if (edge === 'top') {
            px += listEl.offsetWidth / 2;
            py -= padding;
            ny = -1;
        } else if (edge === 'bottom') {
            px += listEl.offsetWidth / 2;
            py += listEl.offsetHeight + padding;
            ny = 1;
        } else if (edge === 'left') {
            px -= padding;
            py += listEl.offsetHeight / 2;
            nx = -1;
        } else { // 'right'
            px += listEl.offsetWidth + padding;
            py += listEl.offsetHeight / 2;
            nx = 1;
        }
        
        const toggleEl = listEl.querySelector(`.port-toggle-${edge}`);
        if (toggleEl && !isTarget) {
            if (edge === 'top') { py -= 42; px += offsetPx; }
            else if (edge === 'bottom') { py += 42; px += offsetPx; }
            else if (edge === 'left') { px -= 42; py += offsetPx; }
            else if (edge === 'right') { px += 42; py += offsetPx; }
        }
        
        return { px, py, nx, ny };
    };

    const getBezierPath = (sourceInfo, targetInfo) => {
        const { px: sx, py: sy, nx: snx, ny: sny } = sourceInfo;
        const { px: tx, py: ty, nx: tnx, ny: tny } = targetInfo;
        
        const dist = Math.sqrt(Math.pow(tx - sx, 2) + Math.pow(ty - sy, 2));
        const offsetScale = Math.max(dist / 2, 60);
        
        const cp1x = sx + (snx * offsetScale);
        const cp1y = sy + (sny * offsetScale);
        
        const cp2x = tx + (tnx * offsetScale);
        const cp2y = ty + (tny * offsetScale);
        
        return `M ${sx} ${sy} C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${tx} ${ty}`;
    };

    const updateConnections = () => {
        svgLayer.innerHTML = `
            <defs>
                <marker id="arrowhead" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto">
                    <polygon points="0 0, 10 3.5, 0 7" fill="#8A94A5"/>
                </marker>
                <marker id="arrowhead-hover" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto">
                    <polygon points="0 0, 10 3.5, 0 7" fill="#c9372c"/>
                </marker>
            </defs>
        `;
        if(!activeBoard.connections) activeBoard.connections = [];
        
        activeBoard.connections.forEach(conn => {
            const sourceEl = canvas.querySelector(`.kanban-list[data-id="${conn.source}"]`);
            const targetEl = canvas.querySelector(`.kanban-list[data-id="${conn.target}"]`);
            if(!sourceEl || !targetEl) return;
            
            const sourceListState = activeBoard.lists.find(l => l.id === conn.source);
            const targetListState = activeBoard.lists.find(l => l.id === conn.target);
            const isAnimating = window.animatingConnIds && (window.animatingConnIds.has(conn.source) || window.animatingConnIds.has(conn.target));
            if (!isAnimating && (
                sourceEl.classList.contains('hidden-list') || 
                targetEl.classList.contains('hidden-list') ||
                (targetListState && targetListState.isTempHiddenForPacking) ||
                (sourceListState && sourceListState.isTempHiddenForPacking)
            )) {
                return;
            }
            
            const sourceEdge = conn.sourcePort || 'right';
            
            // Support dynamic geometric routing OR explicitly pinned target ports (for manual rewiring)
            const sRect = sourceEl.getBoundingClientRect();
            const tRect = targetEl.getBoundingClientRect();
            const autoTargetEdge = (sRect.left > tRect.left) ? 'right' : 'left';
            const targetEdge = conn.targetPort || autoTargetEdge;
            
            let offsetPx = 0;
            const toggleEl = sourceEl.querySelector(`.port-toggle-${sourceEdge}`);
            if (toggleEl) {
                let hasClientHappiness = false, hasMoneySmelling = false, hasNewClients = false, hasPipedrive = false, hasTrello = false, hasTrelloSpeech = false, hasTrello3 = false, hasAds = false, hasAds2 = false;
                activeBoard.connections.forEach(c => {
                    if (c.source === conn.source && c.sourcePort === sourceEdge) {
                        const targList = activeBoard.lists.find(l => l.id === c.target);
                        if (targList) {
                            if (targList.isClientHappiness) hasClientHappiness = true;
                            if (targList.isMoneySmelling) hasMoneySmelling = true;
                            if (targList.isNewClients) hasNewClients = true;
                            if (targList.pipedriveStageId) hasPipedrive = true;
                            if (targList.trackerType === 'trelloSpeech') hasTrelloSpeech = true;
                            if (targList.trackerType === 'trello3') hasTrello3 = true;
                            if ((targList.trelloTasksListId || targList.trelloTasks2ListId || targList.trelloBoardId || targList.trelloListId) && targList.trackerType !== 'ads' && targList.trackerType !== 'ads2' && targList.trackerType !== 'trelloSpeech' && targList.trackerType !== 'trello3') hasTrello = true;
                            if (targList.trackerType === 'ads') hasAds = true;
                            if (targList.trackerType === 'ads2') hasAds2 = true;
                        }
                    }
                });
                
                const targetList = activeBoard.lists.find(l => l.id === conn.target);
                let myType = 'trello';
                if (targetList) {
                    if (targetList.isClientHappiness) myType = 'clientHappiness';
                    else if (targetList.isMoneySmelling) myType = 'moneySmelling';
                    else if (targetList.isNewClients) myType = 'newClients';
                    else if (targetList.pipedriveStageId) myType = 'pipedrive';
                    else if (targetList.trackerType === 'ads') myType = 'ads';
                    else if (targetList.trackerType === 'ads2') myType = 'ads2';
                    else if (targetList.trackerType === 'trelloSpeech') myType = 'trelloSpeech';
                    else if (targetList.trackerType === 'trello3') myType = 'trello3';
                }
                
                const activeTypes = [];
                // Sort according to custom user edge preference, backing up to default otherwise
                if (hasClientHappiness) activeTypes.push('clientHappiness');
                if (hasMoneySmelling) activeTypes.push('moneySmelling');
                if (hasNewClients) activeTypes.push('newClients');
                if (hasPipedrive) activeTypes.push('pipedrive');
                if (hasTrello) activeTypes.push('trello');
                if (hasTrelloSpeech) activeTypes.push('trelloSpeech');
                if (hasTrello3) activeTypes.push('trello3');
                if (hasAds) activeTypes.push('ads');
                if (hasAds2) activeTypes.push('ads2');
                
                const sList = activeBoard.lists.find(l => l.id === conn.source);
                const curOrder = sList && sList.edgeOrder && sList.edgeOrder[sourceEdge] ? sList.edgeOrder[sourceEdge] : ['clientHappiness', 'moneySmelling', 'newClients', 'pipedrive', 'trello', 'trello3', 'trelloSpeech', 'ads', 'ads2'];
                activeTypes.sort((a, b) => {
                    let iA = curOrder.indexOf(a);
                    let iB = curOrder.indexOf(b);
                    if (iA === -1) iA = 999;
                    if (iB === -1) iB = 999;
                    return iA - iB;
                });
                
                let iconIndex = activeTypes.indexOf(myType);
                if (iconIndex === -1) iconIndex = 0;
                
                const totalIcons = activeTypes.length;
                if (totalIcons > 1) {
                    const iconSize = 32;
                    const gap = 18; 
                    const totalSpan = totalIcons * iconSize + (totalIcons - 1) * gap;
                    const startOffset = -totalSpan / 2 + iconSize / 2;
                    offsetPx = startOffset + iconIndex * (iconSize + gap);
                }
            }
            
            const sourceInfo = getPortInfo(sourceEl, sourceEdge, false, offsetPx);
            const targetInfo = getPortInfo(targetEl, targetEdge, true, 0);
            
            const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
            path.setAttribute('d', getBezierPath(sourceInfo, targetInfo));
            path.setAttribute('stroke', '#8A94A5');
            path.setAttribute('stroke-width', '2');
            
            if (isAnimating) {
                const sOp = parseFloat(window.getComputedStyle(sourceEl).opacity);
                const tOp = parseFloat(window.getComputedStyle(targetEl).opacity);
                path.setAttribute('opacity', Math.min(isNaN(sOp) ? 1 : sOp, isNaN(tOp) ? 1 : tOp).toString());
            }
            path.setAttribute('fill', 'none');
            path.setAttribute('marker-end', 'url(#arrowhead)');
            path.style.cursor = 'pointer';
            path.style.pointerEvents = 'stroke';
            
            path.onmouseenter = () => {
                path.setAttribute('stroke', '#c9372c');
                path.setAttribute('stroke-width', '4');
                path.setAttribute('marker-end', 'url(#arrowhead-hover)');
            };
            path.onmouseleave = () => {
                path.setAttribute('stroke', '#8A94A5');
                path.setAttribute('stroke-width', '2');
                path.setAttribute('marker-end', 'url(#arrowhead)');
            };
            if(path) path.onclick = (e) => {
                e.stopPropagation();
                if(confirm("Disconnect these lists?")) {
                    activeBoard.connections = activeBoard.connections.filter(c => c !== conn);
                    saveState();
                    updateConnections();
                }
            };
            
            svgLayer.appendChild(path);
            
            // Generate an invisible, highly active SVG node precisely at the terminal point of the arrow path
            const handle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
            handle.setAttribute('cx', targetInfo.px);
            handle.setAttribute('cy', targetInfo.py);
            handle.setAttribute('r', '12'); // Larger radius to easily catch user mouse actions (optical bounding box)
            handle.setAttribute('fill', 'transparent');
            handle.style.cursor = 'grab';
            handle.style.pointerEvents = 'all';

            handle.onmousedown = (e) => {
                e.stopPropagation();
                e.preventDefault();
                isGlobalDragging = true;
                
                // Erase the old connection visually and from memory so the user "holds" it natively
                activeBoard.connections = activeBoard.connections.filter(c => c !== conn);
                path.remove();
                handle.remove();
                
                const ghostPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
                ghostPath.setAttribute('stroke', '#0c66e4');
                ghostPath.setAttribute('stroke-width', '3');
                ghostPath.setAttribute('stroke-dasharray', '5,5');
                ghostPath.setAttribute('fill', 'none');
                ghostPath.style.pointerEvents = 'none'; 
                
                const initialTarget = { px: targetInfo.px, py: targetInfo.py, nx: targetInfo.nx, ny: targetInfo.ny };
                ghostPath.setAttribute('d', getBezierPath(sourceInfo, initialTarget));
                svgLayer.appendChild(ghostPath);
                
                const onMove = (moveEvt) => {
                    const rect = canvas.getBoundingClientRect();
                    const tx = ((moveEvt.clientX - rect.left) - activeBoard.camera.x) / activeBoard.camera.z;
                    const ty = ((moveEvt.clientY - rect.top) - activeBoard.camera.y) / activeBoard.camera.z;
                    
                    const dx = tx - sourceInfo.px;
                    const dy = ty - sourceInfo.py;
                    let targetNormal = { nx: 0, ny: 0 };
                    if (Math.abs(dx) > Math.abs(dy)) targetNormal.nx = dx > 0 ? -1 : 1;
                    else targetNormal.ny = dy > 0 ? -1 : 1;
                    
                    const tInf = { px: tx, py: ty, nx: targetNormal.nx, ny: targetNormal.ny };
                    ghostPath.setAttribute('d', getBezierPath(sourceInfo, tInf));
                };
                
                const onUp = (upEvt) => {
                    isGlobalDragging = false;
                    document.removeEventListener('mousemove', onMove);
                    document.removeEventListener('mouseup', onUp);
                    ghostPath.remove();
                    
                    const dropEl = document.elementFromPoint(upEvt.clientX, upEvt.clientY);
                    if (dropEl) {
                        const targetListContainer = dropEl.closest('.kanban-list');
                        if (targetListContainer) {
                            const targetListId = targetListContainer.dataset.id;
                            if (targetListId && targetListId !== conn.source) {
                                const rect = targetListContainer.getBoundingClientRect();
                                const dists = {
                                    top: Math.abs(upEvt.clientY - rect.top),
                                    bottom: Math.abs(upEvt.clientY - rect.bottom),
                                    left: Math.abs(upEvt.clientX - rect.left),
                                    right: Math.abs(upEvt.clientX - rect.right)
                                };
                                const newTargetEdge = Object.keys(dists).reduce((a, b) => dists[a] < dists[b] ? a : b);
                                
                                activeBoard.connections.push({
                                    source: conn.source,
                                    target: targetListId,
                                    sourcePort: sourceEdge,
                                    targetPort: newTargetEdge
                                });
                            }
                        }
                    }
                    saveState();
                    updateConnections();
                };
                
                document.addEventListener('mousemove', onMove);
                document.addEventListener('mouseup', onUp);
                onMove(e);
            };
            
            svgLayer.appendChild(handle);
        });
    };

    const updateTransform = () => {
        canvasContent.style.transform = `translate(${activeBoard.camera.x}px, ${activeBoard.camera.y}px) scale(${activeBoard.camera.z})`;
        canvas.style.backgroundPosition = `${activeBoard.camera.x}px ${activeBoard.camera.y}px`;
    };

    if(canvas) canvas.addEventListener('wheel', (e) => {
        const isPinch = e.ctrlKey || e.metaKey;
        const scrollableList = e.target.closest('.card-list, .pinned-list');
        
        // If they are scrolling vertically over a list normally, let the list scroll.
        // If they are physically PINCHING over a list, bypass the list and zoom the board.
        if (!isPinch && scrollableList && scrollableList.scrollHeight > Math.ceil(scrollableList.clientHeight) + 2) {
            return;
        }
        e.preventDefault();
        
        // Tuned for buttery smooth Mac Trackpad Pinch/Zoom and Mouse Wheel
        const zoomSensitivity = isPinch ? 0.002 : 0.001;
        const delta = e.deltaY * -zoomSensitivity;
        const newZ = Math.min(Math.max(0.1, activeBoard.camera.z + delta), 3);
        
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        
        activeBoard.camera.x = mx - (mx - activeBoard.camera.x) * (newZ / activeBoard.camera.z);
        activeBoard.camera.y = my - (my - activeBoard.camera.y) * (newZ / activeBoard.camera.z);
        activeBoard.camera.z = newZ;
        
        updateTransform();
        
        // Debounce cloud saving during zoom to prevent severe network/CPU lag
        if (window.zoomSaveTimeout) clearTimeout(window.zoomSaveTimeout);
        window.zoomSaveTimeout = setTimeout(() => saveState(), 300);
    }, { passive: false });

    if(canvas) canvas.addEventListener('mousedown', (e) => {
        if (e.target === canvas || e.target === svgLayer || e.target === canvasContent) {
            isGlobalDragging = true;
            let startPanX = e.clientX - activeBoard.camera.x;
            let startPanY = e.clientY - activeBoard.camera.y;
            canvas.style.cursor = 'grabbing';

            const onPanMove = (moveEvt) => {
                activeBoard.camera.x = moveEvt.clientX - startPanX;
                activeBoard.camera.y = moveEvt.clientY - startPanY;
                updateTransform();
            };

            const onPanUp = () => {
                isGlobalDragging = false;
                canvas.style.cursor = 'default';
                document.removeEventListener('mousemove', onPanMove);
                document.removeEventListener('mouseup', onPanUp);
                saveState();
            };

            document.addEventListener('mousemove', onPanMove);
            document.addEventListener('mouseup', onPanUp);
        }
    });

    const hiddenListIds = new Set();
    const computeHidden = (sourceId, collapseKey) => {
        if (!activeBoard.connections) return;
        
        let edge = null;
        let tType = null;
        if (collapseKey) {
            const parts = collapseKey.split(':');
            edge = parts[0];
            tType = parts[1];
        }
        
        activeBoard.connections.forEach(c => {
            if (c.source === sourceId && (edge === null || c.sourcePort === edge)) {
                let matches = true;
                if (tType) {
                    const tl = activeBoard.lists.find(l => l.id === c.target);
                    if (tl) {
                        matches = false;
                        if (tType === 'clientHappiness' && tl.isClientHappiness) matches = true;
                        if (tType === 'moneySmelling' && tl.isMoneySmelling) matches = true;
                        if (tType === 'newClients' && tl.isNewClients) matches = true;
                        if (tType === 'pipedrive' && tl.pipedriveStageId) matches = true;
                        if (tType === 'trelloSpeech' && tl.trackerType === 'trelloSpeech') matches = true;
                        if (tType === 'trello3' && tl.trackerType === 'trello3') matches = true;
                        if (tType === 'trello' && (tl.trelloTasksListId || tl.trelloTasks2ListId || tl.trelloBoardId || tl.trelloListId) && tl.trackerType !== 'ads' && tl.trackerType !== 'ads2' && tl.trackerType !== 'trelloSpeech' && tl.trackerType !== 'trello3') matches = true;
                        if (tType === 'ads' && tl.trackerType === 'ads') matches = true;
                            if (tType === 'ads2' && tl.trackerType === 'ads2') matches = true;
                    }
                }
                
                if (matches && !hiddenListIds.has(c.target)) {
                    hiddenListIds.add(c.target);
                    computeHidden(c.target, null);
                }
            }
        });
    };
    
    activeBoard.lists.forEach(l => {
        if (l.collapsedEdges) {
            l.collapsedEdges.forEach(collapseKey => {
                computeHidden(l.id, collapseKey);
            });
        }
    });

    const effectiveFilters = {};
    if (activeBoard.sentimentFilters) {
        Object.keys(activeBoard.sentimentFilters).forEach(key => {
            const lastUS = key.lastIndexOf('_');
            const pId = key.substring(0, lastUS);
            const pType = key.substring(lastUS + 1);
            const color = activeBoard.sentimentFilters[key];
            let allD = new Set();
            const getD = (sId) => {
                if (!activeBoard.connections) return;
                activeBoard.connections.forEach(c => {
                    if (c.source === sId && !allD.has(c.target)) {
                        allD.add(c.target);
                        getD(c.target);
                    }
                    // Upstream graph traversal intentionally removed to prevent sibling branch pollution
                });
            };
            getD(pId);
            allD.forEach(childId => {
                const cl = activeBoard.lists.find(l => l.id === childId);
                if (cl && cl.id !== pId) {
                    if (pType === 'trello' && (cl.trelloTasksListId || cl.trelloTasks2ListId || cl.trelloBoardId || cl.trelloListId) && cl.trackerType !== 'ads' && cl.trackerType !== 'ads2') {
                        effectiveFilters[childId] = { value: color, type: pType };
                    } else if ((pType === 'ads' && cl.trackerType === 'ads') || (pType === 'ads2' && cl.trackerType === 'ads2')) {
                        effectiveFilters[childId] = { value: color, type: pType };
                    } else if (pType === 'clientHappiness' && cl.isClientHappiness) {
                        effectiveFilters[childId] = { value: color, type: pType };
                    } else if (pType === 'moneySmelling' && cl.isMoneySmelling) {
                        effectiveFilters[childId] = { value: color, type: pType };
                    } else if (pType === 'newClients' && cl.isNewClients) {
                        effectiveFilters[childId] = { value: color, type: pType };
                    }
                }
            });
        });
    }

    activeBoard.lists.forEach((list, listIndex) => {
        // Scrub accidental debug titles from localstorage
        if (list.title && (list.title.includes('D:[') || list.title.includes('Eff:['))) {
            list.title = list.title.replace(/D:\[.*?\] M:\[.*?\] \|\s*/g, '').replace(/Eff:\[.*?\] M:\[.*?\] \|\s*/g, '').trim();
            saveState();
        }

        let isFilteredOut = false;
        if (effectiveFilters[list.id]) {
            const hasMatch = list.cards.some(c => {
                const isCHContext = effectiveFilters[list.id].type === 'clientHappiness';
                let col = 'default';
                if (isCHContext) {
                    col = (activeBoard.clientHappinessData && activeBoard.clientHappinessData[c.id]) ? activeBoard.clientHappinessData[c.id] : 'default';
                } else {
                    col = (activeBoard.cardColors && activeBoard.cardColors[c.id]) ? activeBoard.cardColors[c.id] : 'default';
                }
                return col === effectiveFilters[list.id].value;
            });
            if (!hasMatch) isFilteredOut = true;
        }

        const isMeList = list.title && list.title.toLowerCase() === 'me';
        if (!list.trelloTasksListId && !list.trelloTasks2ListId && (list.trelloBoardId || list.trelloListId) && list.trackerType !== 'ads' && list.trackerType !== 'ads2' && list.cards.length === 0 && !hiddenListIds.has(list.id) && !isMeList) {
            isFilteredOut = true;
        }
        
        const hasLastPos = window.lastDOMPositions && window.lastDOMPositions[list.id];

        if (isFilteredOut && (!hasLastPos || list.cards.length === 0)) {
            // Guarantee that empty trackers, regardless of cache state or DOM history, are instantly evicted from canvas draw
            return;
        }

        let listCheckBtn, footerRow;
    const listContainer = document.createElement('div');
        listContainer.className = 'kanban-list list-container managing-board';
        if (list.collapsed) listContainer.classList.add('list-collapsed');
        if (list.theme === 'pipedrive' || (!list.theme && list.pipedriveStageId)) {
            listContainer.classList.add('pipedrive-box');
        }
        if (list.pipedriveStageId || list.trackerType === 'ads' || list.trackerType === 'ads2') listContainer.classList.add('auto-height-list');
        
        const isHiddenOrAnimating = hiddenListIds.has(list.id) || (typeof animatingOutIds !== 'undefined' && animatingOutIds.has(list.id)) || isFilteredOut;
        if (isHiddenOrAnimating) {
            listContainer.classList.add('hidden-list');
            listContainer.style.transition = 'none'; // Ensure CSS transitions don't drag out the death of an object
        }
        listContainer.dataset.id = list.id;
        
        // Universal Canvas Z-Index Engine: The most recently touched container unconditionally jumps to the top relative layer
        if(listContainer) listContainer.addEventListener('mousedown', () => {
            window.highestZIndex = (window.highestZIndex || 1000) + 1;
            // Native styling bypasses WebKit transition locks entirely
            listContainer.style.zIndex = window.highestZIndex;
        });
        
        listContainer.ondragover = (e) => {
            const hasTransfer = Array.from(e.dataTransfer.types).some(t => t.startsWith('application/x-transfer-'));
            if (hasTransfer) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                listContainer.style.boxShadow = '0 0 0 2px #fff, 0 0 0 4px #2a2f35';
            }
        };
        listContainer.ondragleave = (e) => {
            listContainer.style.boxShadow = '';
        };
        listContainer.ondrop = (e) => {
            const transferTypeObj = Array.from(e.dataTransfer.types).find(t => t.startsWith('application/x-transfer-'));
            if (transferTypeObj) {
                e.preventDefault();
                e.stopPropagation();
                listContainer.style.boxShadow = '';
                
                const trackerType = transferTypeObj.replace('application/x-transfer-', '');
                const sourceId = e.dataTransfer.getData(transferTypeObj);
                
                if (sourceId && sourceId !== list.id) {
                    const mappedType = trackerType === 'pd' ? 'pipedrive' : (trackerType === 'ch' ? 'clientHappiness' : (trackerType === 'ms' ? 'moneySmelling' : (trackerType === 'nc' ? 'newClients' : (trackerType === 'trello3' ? 'trello3' : (trackerType === 'trello-speech' ? 'trelloSpeech' : (trackerType === 'ads2' ? 'ads2' : trackerType))))));
                    const formatNameMap = { 'pipedrive': 'Pipedrive', 'clientHappiness': 'Client Happiness', 'moneySmelling': 'Money Smelling', 'newClients': 'New Clients', 'trello': 'Trello', 'ads': 'Ads', 'ads2': 'Ads Tracker 2', 'trelloSpeech': 'Trello Tracker 2', 'trello3': 'Trello Tracker 3' };
                    const formatName = formatNameMap[mappedType];
                    
                    const checkMatch = (t) => {
                        if (!t) return false;
                        if (mappedType === 'pipedrive') return t.pipedriveStageId;
                        if (mappedType === 'clientHappiness') return t.isClientHappiness;
                        if (mappedType === 'moneySmelling') return t.isMoneySmelling;
                        if (mappedType === 'newClients') return t.isNewClients;
                        if (mappedType === 'ads') return t.trackerType === 'ads';
                        if (mappedType === 'ads2') return t.trackerType === 'ads2';
                        if (mappedType === 'trelloSpeech') return t.trackerType === 'trelloSpeech';
                        if (mappedType === 'trello3') return t.trackerType === 'trello3';
                        if (mappedType === 'trello') return (t.trelloListId || t.trelloTasksListId || t.trelloTasks2ListId) && t.trackerType !== 'ads' && t.trackerType !== 'ads2' && t.trackerType !== 'trelloSpeech' && t.trackerType !== 'trello3' && !t.isClientHappiness && !t.isMoneySmelling && !t.isNewClients;
                        return false;
                    };

                    const hasConflict = activeBoard.connections && activeBoard.connections.some(c => {
                        const t = activeBoard.lists.find(l => l.id === c.target);
                        if (c.source !== list.id || !t) return false;
                        return checkMatch(t);
                    });
                    
                    if (hasConflict) {
                        showToast(`This list already has a ${formatName} integration active.`);
                        return;
                    }
                    
                    if (activeBoard.connections) {
                        let transferred = false;
                        activeBoard.connections.forEach(c => {
                            if (c.source === sourceId) {
                                const targetList = activeBoard.lists.find(l => l.id === c.target);
                                if (checkMatch(targetList)) {
                                    c.source = list.id;
                                    transferred = true;
                                }
                            }
                        });
                        
                        if (transferred) {
                            const srcList = activeBoard.lists.find(l => l.id === sourceId);
                            if (srcList) {
                                if (mappedType === 'pipedrive') {
                                    list.pipedriveStageId = srcList.pipedriveStageId;
                                    delete srcList.pipedriveStageId;
                                } else if (mappedType === 'clientHappiness') {
                                    list.isClientHappiness = true;
                                    delete srcList.isClientHappiness;
                                } else if (mappedType === 'moneySmelling') {
                                    list.isMoneySmelling = true;
                                    delete srcList.isMoneySmelling;
                                } else if (mappedType === 'newClients') {
                                    list.isNewClients = true;
                                    delete srcList.isNewClients;
                                } else if (mappedType === 'trello') {
                                    if (srcList.trelloListId) { list.trelloListId = srcList.trelloListId; delete srcList.trelloListId; }
                                    if (srcList.trelloTasksListId) { list.trelloTasksListId = srcList.trelloTasksListId; delete srcList.trelloTasksListId; }
                                    if (srcList.trelloTasks2ListId) { list.trelloTasks2ListId = srcList.trelloTasks2ListId; delete srcList.trelloTasks2ListId; }
                                    if (srcList.trelloBoardId) { list.trelloBoardId = srcList.trelloBoardId; delete srcList.trelloBoardId; }
                                } else if (mappedType === 'ads') {
                                    list.trackerType = 'ads';
                                    if (srcList.trackerType === 'ads' || srcList.trackerType === 'ads2') delete srcList.trackerType;
                                    if (srcList.trelloListId) {
                                        list.trelloListId = srcList.trelloListId;
                                        delete srcList.trelloListId;
                                    }
                                }
                            }

                            if (typeof window.applySmartPacking === 'function') window.applySmartPacking(activeBoard);
                            saveState();
                            if (typeof updateConnections === 'function') updateConnections();
                            render();
                            showToast(`${formatName} Integration Transferred!`);
                        }
                    }
                }
            }
        };
        
        let cx = list.x;
        let cy = list.y;
        
        const needsSpawningVector = isHiddenOrAnimating || !hasLastPos;

        if (needsSpawningVector) {
            const parentConn = activeBoard.connections && activeBoard.connections.find(c => c.target === list.id);
            if (parentConn) {
                const parentList = activeBoard.lists.find(l => l.id === parentConn.source);
                if (parentList) {
                    const cacheKey = typeof animatingOrigins !== 'undefined' && parentList.id + '-' + (parentConn.sourcePort || 'right');
                    const cachedExactPort = typeof animatingOrigins !== 'undefined' ? animatingOrigins[cacheKey] : null;
                    
                    if (cachedExactPort) {
                        cx = cachedExactPort.px - 160;
                        cy = cachedExactPort.py - 50;
                    } else {
                        cx = parentList.x + (parentConn.sourcePort === 'right' ? 320 : parentConn.sourcePort === 'left' ? -160 : 160);
                        cy = parentList.y + (parentConn.sourcePort === 'bottom' ? 100 : parentConn.sourcePort === 'top' ? -100 : 50);
                    }
                }
            }
        }
        
        if (isHiddenOrAnimating) {
            listContainer.dataset.targetX = cx;
            listContainer.dataset.targetY = cy;
        }
        
        if (window.lastDOMPositions && window.lastDOMPositions[list.id]) {
            listContainer.style.left = window.lastDOMPositions[list.id].left;
            listContainer.style.top = window.lastDOMPositions[list.id].top;
            if (window.lastDOMPositions[list.id].zIndex) {
                listContainer.style.zIndex = window.lastDOMPositions[list.id].zIndex;
            }
        } else {
            listContainer.style.left = `${cx}px`;
            listContainer.style.top = `${cy}px`;
        }

        const header = document.createElement('div');
        header.className = 'list-header';
        header.style.cursor = 'grab';
        
        // Custom Absolute Coordinate Drag Engine
        header.onmousedown = (e) => {
            if (e.target.tagName === 'BUTTON' || e.target.tagName === 'SVG' || e.target.tagName === 'CIRCLE' || e.target.isContentEditable) return;
            e.preventDefault();
            
            isGlobalDragging = true;
            let startX = e.clientX;
            let startY = e.clientY;
            let initialGrabX = list.x;
            let initialGrabY = list.y;
            list.isManualLayout = true;
            listContainer.classList.add('dragging');
            header.style.cursor = 'grabbing';
            
            let siblingsToMove = [];
            const getGroupType = (l) => {
                if (l.trackerType === 'trelloSpeech') return 'trelloSpeech';
                if (l.trackerType === 'trello3') return 'trello3';
                if (l.trackerType === 'ads') return 'ads';
                if (l.trackerType === 'ads2') return 'ads2';
                if (l.trelloTasksListId || l.trelloTasks2ListId) return null; // Explicitly decouple Trello Tasks from cluster grouping
                if ((l.trelloListId || l.trelloBoardId) && !l.isClientHappiness && !l.isMoneySmelling) return 'trello';
                if (l.isClientHappiness) return 'ch';
                if (l.isMoneySmelling) return 'ms';
                if (l.pipedriveStageId) return 'pd';
                return null;
            };
            
            if (activeBoard.connections) {
                const groupType = getGroupType(list);
                if (groupType) {
                    const parentConns = activeBoard.connections.filter(c => c.target === list.id);
                    parentConns.forEach(pConn => {
                        activeBoard.connections.forEach(c => {
                            if (c.source === pConn.source && c.target !== list.id) {
                                const sib = activeBoard.lists.find(l => l.id === c.target);
                                if (sib && getGroupType(sib) === groupType && !siblingsToMove.includes(sib)) {
                                    siblingsToMove.push(sib);
                                }
                            }
                        });
                    });
                }
            }
            
            let shiftUsedDuringDrag = false;
            const onMouseMove = (moveEvent) => {
                if (moveEvent.shiftKey) shiftUsedDuringDrag = true;
                const dx = (moveEvent.clientX - startX) / activeBoard.camera.z;
                const dy = (moveEvent.clientY - startY) / activeBoard.camera.z;
                
                list.x += dx;
                list.y += dy;
                
                if (!moveEvent.shiftKey) {
                    siblingsToMove.forEach(sib => {
                        sib.isManualLayout = true; // Ensure siblings also permanently opt-out of mathematical snap-back during mid-drag visual physics
                        sib.x += dx;
                        sib.y += dy;
                        const sibDom = document.querySelector(`.kanban-list[data-id="${sib.id}"]`);
                        if (sibDom) {
                            sibDom.style.left = `${sib.x}px`;
                            sibDom.style.top = `${sib.y}px`;
                        }
                    });
                }
                
                startX = moveEvent.clientX;
                startY = moveEvent.clientY;
                
                listContainer.style.left = `${list.x}px`;
                listContainer.style.top = `${list.y}px`;
                updateConnections();
            };
            
            const onMouseUp = () => {
                isGlobalDragging = false;
                document.removeEventListener('mousemove', onMouseMove);
                document.removeEventListener('mouseup', onMouseUp);
                listContainer.classList.remove('dragging');
                header.style.cursor = 'grab';
                
                const groupType = getGroupType(list);
                if ((groupType === 'trello' || groupType === 'trelloSpeech' || groupType === 'trello3') && !shiftUsedDuringDrag) {
                    const pConn = activeBoard.connections.find(c => c.target === list.id);
                    const motherList = pConn ? activeBoard.lists.find(l => l.id === pConn.source) : null;
                    if (motherList) {
                        let totalDx = list.x - initialGrabX;
                        let totalDy = list.y - initialGrabY;
                        
                        if (groupType === 'trello3') {
                            if (motherList.trello3OffsetX === undefined) motherList.trello3OffsetX = 800;
                            if (motherList.trello3SpacingY === undefined) motherList.trello3SpacingY = 60;
                            motherList.trello3OffsetX += totalDx;
                            motherList.trello3SpacingY -= totalDy;
                        } else if (groupType === 'trelloSpeech') {
                            if (motherList.trelloSpeechOffsetX === undefined) motherList.trelloSpeechOffsetX = 800;
                            if (motherList.trelloSpeechSpacingY === undefined) motherList.trelloSpeechSpacingY = 60;
                            motherList.trelloSpeechOffsetX += totalDx;
                            motherList.trelloSpeechSpacingY -= totalDy;
                        } else {
                            if (motherList.trelloOffsetX === undefined) motherList.trelloOffsetX = 0;
                            if (motherList.trelloSpacingY === undefined) motherList.trelloSpacingY = 60;
                            motherList.trelloOffsetX += totalDx;
                            motherList.trelloSpacingY -= totalDy;
                        }
                        
                        delete list.isManualLayout;
                        siblingsToMove.forEach(s => delete s.isManualLayout);
                        
                        if (window.applySmartPacking) window.applySmartPacking(activeBoard);
                        if (window.render) window.render();
                    }
                }
                
                saveState();
            };
            
            document.addEventListener('mousemove', onMouseMove);
            document.addEventListener('mouseup', onMouseUp);
        };
        
        const titleH2 = document.createElement('h2');
        titleH2.textContent = list.title;
        titleH2.className = 'editable-board-title';
        if ((list.trelloListId || list.trelloTasksListId || list.trelloTasks2ListId || list.trackerType === 'trello') && list.trackerType !== 'ads' && list.trackerType !== 'ads2') {
            titleH2.title = 'Click to copy';
        } else {
            titleH2.title = 'Click to rename';
        }
        
        if(titleH2) titleH2.onclick = (e) => {
            if ((list.trelloListId || list.trelloTasksListId || list.trelloTasks2ListId || list.trackerType === 'trello') && list.trackerType !== 'ads' && list.trackerType !== 'ads2') {
                const textToCopy = list.title || titleH2.textContent;
                
                let fallbackSuccess = false;
                try {
                    const textArea = document.createElement("textarea");
                    textArea.value = textToCopy;
                    textArea.style.position = "fixed";
                    textArea.style.opacity = "0";
                    textArea.style.left = "0";
                    textArea.style.top = "0";
                    document.body.appendChild(textArea);
                    textArea.focus();
                    textArea.select();
                    fallbackSuccess = document.execCommand('copy');
                    document.body.removeChild(textArea);
                } catch (err) {
                    console.error('Fallback copy failed', err);
                }

                if (fallbackSuccess) {
                    showToast("Title copied to clipboard!");
                } else if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(textToCopy).then(() => {
                        showToast("Title copied to clipboard!");
                    }).catch(err => {
                        console.error('All copy methods failed', err);
                    });
                }
                return;
            }

            titleH2.contentEditable = 'true';
            titleH2.classList.add('editing');
            titleH2.focus();
            
            if (document.caretRangeFromPoint) {
                const caret = document.caretRangeFromPoint(e.clientX, e.clientY);
                if (caret) {
                    const sel = window.getSelection();
                    sel.removeAllRanges();
                    sel.addRange(caret);
                }
            } else if (document.caretPositionFromPoint) {
                const pos = document.caretPositionFromPoint(e.clientX, e.clientY);
                if (pos) {
                    const sel = window.getSelection();
                    sel.collapse(pos.offsetNode, pos.offset);
                }
            }
        };
        
        titleH2.onblur = () => {
            titleH2.contentEditable = 'false';
            titleH2.classList.remove('editing');
            const newTitle = titleH2.textContent.trim();
            if (newTitle && newTitle !== list.title) {
                list.title = newTitle;
                saveState();
                render();
            } else {
                titleH2.textContent = list.title;
            }
        };
        
        titleH2.onkeydown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                titleH2.blur();
            }
        };

        const optionsWrap = document.createElement('div');
        optionsWrap.style.position = 'relative';

        const optionsBtn = document.createElement('button');
        optionsBtn.className = 'icon-btn';
        optionsBtn.title = 'List Options';
        optionsBtn.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"></circle><circle cx="12" cy="12" r="2"></circle><circle cx="19" cy="12" r="2"></circle></svg>`;

        const optionsMenu = document.createElement('div');
        optionsMenu.className = 'list-options-menu';
        optionsMenu.style.display = 'none';

        const addDiv = () => {
            if (optionsMenu.children.length > 0 && !optionsMenu.lastElementChild.classList.contains('list-option-divider')) {
                const div = document.createElement('div');
                div.className = 'list-option-divider';
                optionsMenu.appendChild(div);
            }
        };

        // GROUP 1: INTEGRATIONS
        if (activeBoard.trelloBoardId && !list.trelloListId) {
            const opt = document.createElement('div');
            opt.className = 'list-option-item';
            opt.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg><span>Trello Tracker 1</span>`;
            opt.onclick = (e) => {
                e.stopPropagation();
                openTrelloMappingGenerator(list);
                optionsMenu.style.display = 'none';
            };
            optionsMenu.appendChild(opt);
        }

        if (activeBoard.trelloBoardId && (list.trackerType === 'ads' || !list.trelloListId)) {
            const isUnlink = list.trelloListId && list.trackerType === 'ads';
            const icon = isUnlink ? `<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>` : `<polyline points="23 6 13.5 15.5 8.5 10.5 1 18"></polyline><polyline points="17 6 23 6 23 12"></polyline>`;
            const text = isUnlink ? 'Unlink Ads Tracker' : 'Ads Tracker';
            
            const opt = document.createElement('div');
            opt.className = 'list-option-item';
            opt.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icon}</svg><span>${text}</span>`;
            if(opt) opt.onclick = (e) => {
                e.stopPropagation();
                if (list.trelloListId && list.trackerType === 'ads') {
                    if(confirm("Unlink this Ads tracker layout?")) {
                        list.trelloListId = null;
                        list.trackerType = null;
                        list.cards = list.cards.filter(c => !c.isTrello);
                        saveState();
                        render();
                    }
                } else openTrelloMappingGenerator(list, 'ads');
                optionsMenu.style.display = 'none';
            };
            optionsMenu.appendChild(opt);
        }

        if (activeBoard.trelloBoardId && (list.trackerType === 'ads2' || !list.trelloListId)) {
            const isUnlink = list.trelloListId && list.trackerType === 'ads2';
            const icon = isUnlink ? `<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>` : `<polyline points="23 6 13.5 15.5 8.5 10.5 1 18"></polyline><polyline points="17 6 23 6 23 12"></polyline>`;
            const text = isUnlink ? 'Unlink Ads Tracker' : 'Ads Tracker 2';
            
            const opt = document.createElement('div');
            opt.className = 'list-option-item';
            opt.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icon}</svg><span>${text}</span>`;
            if(opt) opt.onclick = (e) => {
                e.stopPropagation();
                if (list.trelloListId && list.trackerType === 'ads2') {
                    if(confirm("Unlink this Ads tracker layout?")) {
                        list.trelloListId = null;
                        list.trackerType = null;
                        list.cards = list.cards.filter(c => !c.isTrello);
                        saveState();
                        render();
                    }
                } else openTrelloMappingGenerator(list, 'ads2');
                optionsMenu.style.display = 'none';
            };
            optionsMenu.appendChild(opt);
        }

        if (activeBoard.trelloBoardId && !list.trelloListId) {
            const opt = document.createElement('div');
            opt.className = 'list-option-item';
            opt.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg><span>Trello Tracker 2</span>`;
            opt.onclick = (e) => {
                e.stopPropagation();
                openTrelloMappingGenerator(list, 'trelloSpeech');
                optionsMenu.style.display = 'none';
            };
            optionsMenu.appendChild(opt);
        }

        if (activeBoard.trelloBoardId && !list.trelloListId) {
            const opt = document.createElement('div');
            opt.className = 'list-option-item';
            opt.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg><span>Trello Tracker 3</span>`;
            opt.onclick = (e) => {
                e.stopPropagation();
                openTrelloMappingGenerator(list, 'trello3');
                optionsMenu.style.display = 'none';
            };
            optionsMenu.appendChild(opt);
        }

        if (activeBoard.pipedrivePipelineId) {
            const isUnlink = !!list.pipedriveStageId;
            const icon = isUnlink ? `<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>` : `<polyline points="20 6 9 17 4 12"></polyline>`;
            const text = isUnlink ? 'Unlink Pipedrive' : 'Pipedrive Tracker';
            
            const opt = document.createElement('div');
            opt.className = 'list-option-item';
            opt.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icon}</svg><span>${text}</span>`;
            if(opt) opt.onclick = (e) => {
                e.stopPropagation();
                if (list.pipedriveStageId) {
                    if(confirm("Unlink this Pipedrive tracker layout?")) {
                        list.pipedriveStageId = null;
                        list.cards = list.cards.filter(c => !c.isPipedrive);
                        saveState();
                        render();
                    }
                } else openPipedriveMappingGenerator(list);
                optionsMenu.style.display = 'none';
            };
            optionsMenu.appendChild(opt);
        }

        const existingClientHappinessConn = (activeBoard.connections || []).find(c => 
            c.source === list.id && activeBoard.lists.find(l => l.id === c.target && l.isClientHappiness)
        );
        const curHappinessIcon = existingClientHappinessConn ? `<polyline points="20 6 9 17 4 12"></polyline>` : `<circle cx="12" cy="12" r="10"></circle><path d="M8 14s1.5 2 4 2 4-2 4-2"></path><line x1="9" y1="9" x2="9.01" y2="9"></line><line x1="15" y1="9" x2="15.01" y2="9"></line>`;
        const curHappinessText = existingClientHappinessConn ? 'Update Client Happiness' : 'Client Happiness';

        const clientHappinessOption = document.createElement('div');
        clientHappinessOption.className = 'list-option-item';
        clientHappinessOption.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${curHappinessIcon}</svg><span>${curHappinessText}</span>`;
        if(clientHappinessOption) clientHappinessOption.onclick = (e) => {
            e.stopPropagation();
            optionsMenu.style.display = 'none';
            pendingSourceList = list;
            
            const curBoard = boards.find(b => b.id === activeBoardId);
            const existingConnections = (curBoard.connections || []).filter(c => c.source === list.id && curBoard.lists.find(l => l.id === c.target && l.isClientHappiness));
            if (existingConnections.length > 0) {
                const clientHappinessSpawnDirectionEl = document.getElementById('clientHappinessSpawnDirection');
                const clientHappinessTargetPortEl = document.getElementById('clientHappinessTargetPort');
                if (clientHappinessSpawnDirectionEl) clientHappinessSpawnDirectionEl.value = existingConnections[0].sourcePort || 'right';
                const opp = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
                if (existingConnections[0].targetPort !== opp[existingConnections[0].sourcePort || 'right']) {
                    if (clientHappinessTargetPortEl) clientHappinessTargetPortEl.value = existingConnections[0].targetPort || 'auto';
                } else {
                    if (clientHappinessTargetPortEl) clientHappinessTargetPortEl.value = 'auto';
                }
            } else {
                const clientHappinessSpawnDirectionEl = document.getElementById('clientHappinessSpawnDirection');
                const clientHappinessTargetPortEl = document.getElementById('clientHappinessTargetPort');
                if(clientHappinessSpawnDirectionEl) clientHappinessSpawnDirectionEl.value = 'right';
                if(clientHappinessTargetPortEl) clientHappinessTargetPortEl.value = 'auto';
            }
            
            if (clientHappinessMappingModal) {
                document.getElementById('generateClientHappinessTrackerBtn').textContent = existingClientHappinessConn ? "Update Tracker Position" : "Create Tracker";
                const unlinkBtn = document.getElementById('unlinkClientHappinessTrackerBtn');
                if (unlinkBtn) {
                    unlinkBtn.style.display = existingClientHappinessConn ? 'block' : 'none';
                }
                clientHappinessMappingModal.classList.add('active');
            }
        };
        optionsMenu.appendChild(clientHappinessOption);

        const existingMoneySmellingConn = (activeBoard.connections || []).find(c => 
            c.source === list.id && activeBoard.lists.find(l => l.id === c.target && l.isMoneySmelling)
        );
        const curMoneySmellingIcon = existingMoneySmellingConn ? `<polyline points="20 6 9 17 4 12"></polyline>` : `<line x1="12" y1="1" x2="12" y2="23"></line><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path>`;
        const curMoneySmellingText = existingMoneySmellingConn ? 'Update Money Smelling' : 'Money Smelling';

        const moneySmellingOption = document.createElement('div');
        moneySmellingOption.className = 'list-option-item';
        moneySmellingOption.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${curMoneySmellingIcon}</svg><span>${curMoneySmellingText}</span>`;
        if(moneySmellingOption) moneySmellingOption.onclick = (e) => {
            e.stopPropagation();
            optionsMenu.style.display = 'none';
            pendingSourceList = list;
            
            const curBoard = boards.find(b => b.id === activeBoardId);
            const existingConnections = (curBoard.connections || []).filter(c => c.source === list.id && curBoard.lists.find(l => l.id === c.target && l.isMoneySmelling));
            if (existingConnections.length > 0) {
                const moneySmellingSpawnDirectionEl = document.getElementById('moneySmellingSpawnDirection');
                const moneySmellingTargetPortEl = document.getElementById('moneySmellingTargetPort');
                if (moneySmellingSpawnDirectionEl) moneySmellingSpawnDirectionEl.value = existingConnections[0].sourcePort || 'right';
                const opp = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
                if (existingConnections[0].targetPort !== opp[existingConnections[0].sourcePort || 'right']) {
                    if (moneySmellingTargetPortEl) moneySmellingTargetPortEl.value = existingConnections[0].targetPort || 'auto';
                } else {
                    if (moneySmellingTargetPortEl) moneySmellingTargetPortEl.value = 'auto';
                }
            } else {
                const moneySmellingSpawnDirectionEl = document.getElementById('moneySmellingSpawnDirection');
                const moneySmellingTargetPortEl = document.getElementById('moneySmellingTargetPort');
                if(moneySmellingSpawnDirectionEl) moneySmellingSpawnDirectionEl.value = 'right';
                if(moneySmellingTargetPortEl) moneySmellingTargetPortEl.value = 'auto';
            }
            
            if (moneySmellingMappingModal) {
                document.getElementById('generateMoneySmellingTrackerBtn').textContent = existingMoneySmellingConn ? "Update Tracker Position" : "Create Tracker";
                moneySmellingMappingModal.classList.add('active');
            }
        };
        optionsMenu.appendChild(moneySmellingOption);

        const existingNewClientsConn = (activeBoard.connections || []).find(c => 
            c.source === list.id && activeBoard.lists.find(l => l.id === c.target && l.isNewClients)
        );
        const curNewClientsIcon = existingNewClientsConn ? `<polyline points="20 6 9 17 4 12"></polyline>` : `<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path>`;
        const curNewClientsText = existingNewClientsConn ? 'Update New Clients' : 'New Clients';

        const newClientsOption = document.createElement('div');
        newClientsOption.className = 'list-option-item';
        newClientsOption.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${curNewClientsIcon}</svg><span>${curNewClientsText}</span>`;
        if(newClientsOption) newClientsOption.onclick = (e) => {
            e.stopPropagation();
            optionsMenu.style.display = 'none';
            pendingSourceList = list;
            
            const curBoard = boards.find(b => b.id === activeBoardId);
            const existingConnections = (curBoard.connections || []).filter(c => c.source === list.id && curBoard.lists.find(l => l.id === c.target && l.isNewClients));
            if (existingConnections.length > 0) {
                const newClientsSpawnDirectionEl = document.getElementById('newClientsSpawnDirection');
                const newClientsTargetPortEl = document.getElementById('newClientsTargetPort');
                if (newClientsSpawnDirectionEl) newClientsSpawnDirectionEl.value = existingConnections[0].sourcePort || 'right';
                const opp = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
                if (existingConnections[0].targetPort !== opp[existingConnections[0].sourcePort || 'right']) {
                    if (newClientsTargetPortEl) newClientsTargetPortEl.value = existingConnections[0].targetPort || 'auto';
                } else {
                    if (newClientsTargetPortEl) newClientsTargetPortEl.value = 'auto';
                }
            } else {
                const newClientsSpawnDirectionEl = document.getElementById('newClientsSpawnDirection');
                const newClientsTargetPortEl = document.getElementById('newClientsTargetPort');
                if(newClientsSpawnDirectionEl) newClientsSpawnDirectionEl.value = 'right';
                if(newClientsTargetPortEl) newClientsTargetPortEl.value = 'auto';
            }
            
            if (newClientsMappingModal) {
                document.getElementById('generateNewClientsTrackerBtn').textContent = existingNewClientsConn ? "Update Tracker Position" : "Create Tracker";
                newClientsMappingModal.classList.add('active');
            }
        };
        optionsMenu.appendChild(newClientsOption);
        
        // GROUP 2: LAYOUT SETTINGS
        if (activeBoard.trelloBoardId) {
            addDiv();

            if (list.trelloListId) {
                if (list.trackerType !== 'ads' && list.trackerType !== 'ads2' && list.trackerType !== 'trelloSpeech' && list.trackerType !== 'trello3') {
                    const t1Option = document.createElement('div');
                    t1Option.className = 'list-option-item';
                    t1Option.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg><span>Unlink Trello Tracker 1</span>`;
                    t1Option.onclick = (e) => {
                        e.stopPropagation();
                        if(confirm("Unlink Trello Tracker 1?")) {
                            list.trelloListId = null;
                            list.cards = list.cards.filter(c => !c.isTrello);
                            saveState();
                            render();
                        }
                        optionsMenu.style.display = 'none';
                    };
                    optionsMenu.appendChild(t1Option);
                } else if (list.trackerType === 'trelloSpeech') {
                    const t2Option = document.createElement('div');
                    t2Option.className = 'list-option-item';
                    t2Option.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg><span>Unlink Trello Tracker 2</span>`;
                    t2Option.onclick = (e) => {
                        e.stopPropagation();
                        if(confirm("Unlink Trello Tracker 2?")) {
                            list.trelloListId = null;
                            list.trackerType = null;
                            list.cards = list.cards.filter(c => !c.isTrello);
                            saveState();
                            render();
                        }
                        optionsMenu.style.display = 'none';
                    };
                    optionsMenu.appendChild(t2Option);
                } else if (list.trackerType === 'trello3') {
                    const t3Option = document.createElement('div');
                    t3Option.className = 'list-option-item';
                    t3Option.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg><span>Unlink Trello Tracker 3</span>`;
                    t3Option.onclick = (e) => {
                        e.stopPropagation();
                        if(confirm("Unlink Trello Tracker 3?")) {
                            list.trelloListId = null;
                            list.trackerType = null;
                            list.cards = list.cards.filter(c => !c.isTrello);
                            saveState();
                            render();
                        }
                        optionsMenu.style.display = 'none';
                    };
                    optionsMenu.appendChild(t3Option);
                }
            }

            const isTasksUnlink = !!list.trelloTasksListId;
            const tasksIcon = isTasksUnlink ? `<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>` : `<path d="M9 11l3 3L22 4"></path><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path>`;
            const tasksText = isTasksUnlink ? 'Unlink Trello Tasks' : 'Link Trello Tasks';
            
            const tasksOption = document.createElement('div');
            tasksOption.className = 'list-option-item';
            tasksOption.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${tasksIcon}</svg><span>${tasksText}</span>`;
            if(tasksOption) tasksOption.onclick = (e) => {
                e.stopPropagation();
                if (list.trelloTasksListId) {
                    if(confirm("Unlink this Trello tasks list?")) {
                        list.trelloTasksListId = null;
                        list.trelloTasksBoardId = null;
                        list.cards = list.cards.filter(c => !c.isTrelloTask);
                        saveState();
                        render();
                    }
                } else {
                    window.pendingTrelloTasksIndex = 1;
                    openTrelloTasksMappingModal(list);
                }
                optionsMenu.style.display = 'none';
            };
            optionsMenu.appendChild(tasksOption);

            const isTasks2Unlink = !!list.trelloTasks2ListId;
            const tasks2Text = isTasks2Unlink ? 'Unlink Trello Tasks 2' : 'Link Trello Tasks 2';
            const tasks2Option = document.createElement('div');
            tasks2Option.className = 'list-option-item';
            tasks2Option.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${tasksIcon}</svg><span>${tasks2Text}</span>`;
            if(tasks2Option) tasks2Option.onclick = (e) => {
                e.stopPropagation();
                if (list.trelloTasks2ListId) {
                    if(confirm("Unlink Trello Tasks 2 list?")) {
                        list.trelloTasks2ListId = null;
                        list.trelloTasks2BoardId = null;
                        list.cards = list.cards.filter(c => !c.isTrelloTask2);
                        saveState();
                        render();
                    }
                } else {
                    window.pendingTrelloTasksIndex = 2;
                    openTrelloTasksMappingModal(list);
                }
                optionsMenu.style.display = 'none';
            };
            optionsMenu.appendChild(tasks2Option);
        }


        const isShowCheck = activeBoard.showListCheck && activeBoard.showListCheck[list.id];
        const checkOptionText = isShowCheck ? 'Hide List Check' : 'Show List Check';
        const checkOptionIcon = isShowCheck 
            ? `<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24M1 1l22 22"></path>`
            : `<circle cx="12" cy="12" r="10"></circle><path d="M9 12l2 2 4-4"></path>`;

        const checkOption = document.createElement('div');
        checkOption.className = 'list-option-item';
        checkOption.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${checkOptionIcon}</svg><span>${checkOptionText}</span>`;
        if (checkOption) checkOption.onclick = (e) => {
            e.stopPropagation();
            if (!activeBoard.showListCheck) activeBoard.showListCheck = {};
            activeBoard.showListCheck[list.id] = !activeBoard.showListCheck[list.id];
            saveState();
            render();
            optionsMenu.style.display = 'none';
        };
        optionsMenu.appendChild(checkOption);
        
        const linkOptionText = (activeBoard.listLinks && activeBoard.listLinks[list.id]) ? 'Edit External Link' : 'Set External Link';
        const linkOption = document.createElement('div');
        linkOption.className = 'list-option-item';
        linkOption.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg><span>${linkOptionText}</span>`;
        if (linkOption) linkOption.onclick = (e) => {
            e.stopPropagation();
            const currentLink = (activeBoard.listLinks && activeBoard.listLinks[list.id]) || '';
            activeExternalLinkListId = list.id;
            
            if (setExternalLinkModal && externalLinkInput) {
                externalLinkInput.value = currentLink;
                setExternalLinkModal.classList.add('active');
                setTimeout(() => externalLinkInput.focus(), 50);
            }
            optionsMenu.style.display = 'none';
        };
        optionsMenu.appendChild(linkOption);

        const isShowCardsCheck = activeBoard.showCardsCheck && activeBoard.showCardsCheck[list.id];
        const cardsCheckOptionText = isShowCardsCheck ? 'Hide Cards Check' : 'Show Cards Check';
        const cardsCheckOptionIcon = isShowCardsCheck
            ? `<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24M1 1l22 22"></path>`
            : `<path d="M9 11l3 3L22 4"></path><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path>`;

        const cardsCheckOption = document.createElement('div');
        cardsCheckOption.className = 'list-option-item';
        cardsCheckOption.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${cardsCheckOptionIcon}</svg><span>${cardsCheckOptionText}</span>`;
        if (cardsCheckOption) cardsCheckOption.onclick = (e) => {
            e.stopPropagation();
            if (!activeBoard.showCardsCheck) activeBoard.showCardsCheck = {};
            activeBoard.showCardsCheck[list.id] = !activeBoard.showCardsCheck[list.id];
            saveState();
            render();
            optionsMenu.style.display = 'none';
        };
        optionsMenu.appendChild(cardsCheckOption);

        const robotCheckOption = document.createElement('div');
        robotCheckOption.className = 'list-option-item';
        robotCheckOption.innerHTML = `<span style="font-size: 16px; margin-right: 8px; width: 16px; display: inline-block; text-align: center;">🤖</span><span>Robot check</span>${list.robotCheck ? '<svg style="margin-left: auto;" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg>' : ''}`;
        if (robotCheckOption) robotCheckOption.onclick = (e) => {
            e.stopPropagation();
            list.robotCheck = !list.robotCheck;
            saveState();
            render();
            optionsMenu.style.display = 'none';
        };
        optionsMenu.appendChild(robotCheckOption);

        if (list.pipedriveStageId) {
            addDiv();
            let isShowingQual = list.showQualification;
            if (isShowingQual === undefined) {
                isShowingQual = (String(list.pipedriveStageId) === String(activeBoard.pipedriveFirstStageId));
            }
            
            const qualOption = document.createElement('div');
            qualOption.className = 'list-option-item';
            const qualOptionText = isShowingQual ? 'Hide Qualification' : 'Show Qualification';
            const qualOptionIcon = isShowingQual
                ? `<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24M1 1l22 22"></path>`
                : `<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>`;
                
            qualOption.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${qualOptionIcon}</svg><span>${qualOptionText}</span>`;
            if(qualOption) qualOption.onclick = (e) => {
                e.stopPropagation();
                list.showQualification = !isShowingQual;
                // If they specifically untoggled the legacy first stage, we might detach it globally, 
                // but setting list.showQualification = false overrides the legacy check anyway.
                saveState();
                render();
                optionsMenu.style.display = 'none';
            };
            optionsMenu.appendChild(qualOption);
        }

        addDiv();
        const themeOption = document.createElement('div');
        themeOption.className = 'list-option-item';
        let currentTheme = list.theme || (list.pipedriveStageId ? 'pipedrive' : 'default');
        let nextTheme = currentTheme === 'default' ? 'pipedrive' : 'default';
        let themeName = nextTheme === 'pipedrive' ? 'Dark Theme' : 'Light Theme';
        let themeIcon = nextTheme === 'pipedrive' ? `<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>` : `<circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>`;
        
        themeOption.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${themeIcon}</svg><span>Switch to ${themeName}</span>`;
        if(themeOption) themeOption.onclick = (e) => {
            e.stopPropagation();
            list.theme = nextTheme;
            saveState();
            render();
            optionsMenu.style.display = 'none';
        };
        optionsMenu.appendChild(themeOption);

        // GROUP 4: DANGER ZONE
        addDiv();
        const deleteOption = document.createElement('div');
        deleteOption.className = 'list-option-item text-danger';
        deleteOption.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg><span>Delete List</span>`;
        if(deleteOption) deleteOption.onclick = (e) => {
            e.stopPropagation();
            if(confirm("Delete this entire list?")) {
                const actualIndex = activeBoard.lists.findIndex(l => l.id === list.id);
                if (actualIndex > -1) {
                    activeBoard.lists.splice(actualIndex, 1);
                }
                
                // Strictly purge all orphaned geometric connections mapping to or from the destroyed list
                if (activeBoard.connections) {
                    activeBoard.connections = activeBoard.connections.filter(c => c.source !== list.id && c.target !== list.id);
                }
                
                saveState();
                render();
            }
        };
        optionsMenu.appendChild(deleteOption);

        if(optionsBtn) optionsBtn.onclick = (e) => {
            e.stopPropagation();
            document.querySelectorAll('.list-options-menu').forEach(m => {
                if(m !== optionsMenu) m.style.display = 'none';
            });
            const willShow = optionsMenu.style.display === 'none';
            optionsMenu.style.display = willShow ? 'block' : 'none';
            if (willShow) {
                const closeMenu = (ev) => {
                    if (!optionsWrap.contains(ev.target)) {
                        optionsMenu.style.display = 'none';
                        document.removeEventListener('click', closeMenu);
                    }
                };
                setTimeout(() => document.addEventListener('click', closeMenu), 10);
            }
        };

        const buttonsSet = document.createElement('div');
        buttonsSet.style.display = 'flex';
        buttonsSet.style.alignItems = 'center';
        buttonsSet.style.gap = '8px'; // Increased gap for spacing

        if (list.robotCheck) {
            const robotIcon = document.createElement('button');
            robotIcon.className = 'icon-btn';
            robotIcon.innerHTML = '🤖';
            robotIcon.style.fontSize = '16px';
            robotIcon.title = 'Agent Preview';
            robotIcon.onclick = (e) => {
                e.stopPropagation();
                const modal = document.getElementById('agentPreviewModal');
                if (modal) {
                    modal.classList.add('active');
                    window.renderAgentPreview('all');
                }
            };
            buttonsSet.appendChild(robotIcon);
        }

        buttonsSet.appendChild(optionsBtn);
        optionsWrap.appendChild(buttonsSet);
        optionsWrap.appendChild(optionsMenu);

        const titleRow = document.createElement('div');
        titleRow.style.display = 'flex';
        titleRow.style.justifyContent = 'space-between';
        titleRow.style.alignItems = 'center';
        titleRow.style.width = '100%';
        titleRow.style.gap = '8px';
        
        titleH2.style.flexGrow = '1';
        titleH2.style.marginRight = '8px'; // Give title breathing room to the right
        
        const rightControls = document.createElement('div');
        rightControls.style.display = 'flex';
        rightControls.style.alignItems = 'center';
        rightControls.style.gap = '4px';
        rightControls.style.flexShrink = '0';
        
        rightControls.appendChild(optionsWrap);
        
        titleRow.appendChild(titleH2);
        titleRow.appendChild(rightControls);
        
        header.style.flexDirection = 'column';
        header.style.alignItems = 'stretch';
        header.appendChild(titleRow);
        
        if (list.trelloListId) {
            const tBadge = document.createElement('span');
            if (list.trackerType === 'ads') {
                const cardCount = list.cards ? list.cards.length : 0;
                tBadge.innerHTML = `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="margin-right:4px; margin-bottom:-1px;"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"></polyline><polyline points="17 6 23 6 23 12"></polyline></svg>Ads Tracker (${cardCount})`;
                tBadge.title = "Connected as an Ads Tracker";
                tBadge.style.background = 'rgba(0, 188, 212, 0.15)';
                tBadge.style.color = '#00838F';
                tBadge.style.border = '1px solid rgba(0, 188, 212, 0.3)';
            } else if (list.trackerType === 'ads2') {
                const cardCount = list.cards ? list.cards.length : 0;
                tBadge.innerHTML = `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="margin-right:4px; margin-bottom:-1px;"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"></polyline><polyline points="17 6 23 6 23 12"></polyline></svg>Ads Tracker 2 (${cardCount})`;
                tBadge.title = "Connected as an Ads Tracker 2";
                tBadge.style.background = 'rgba(0, 188, 212, 0.15)';
                tBadge.style.color = '#00838F';
                tBadge.style.border = '1px solid rgba(0, 188, 212, 0.3)';
            } else if (list.trackerType === 'trelloSpeech') {
                tBadge.innerHTML = `<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" style="margin-right:4px; margin-bottom:-1px;"><path d="M19 3H5C3.89543 3 3 3.89543 3 5V19C3 20.1046 3.89543 21 5 21H19C20.1046 21 21 20.1046 21 19V5C21 3.89543 20.1046 3 19 3ZM10 17C10 17.5523 9.55228 18 9 18H7C6.44772 18 6 17.5523 6 17V7C6 6.44772 6.44772 6 7 6H9C9.55228 6 10 6.44772 10 7V17ZM18 13C18 13.5523 17.5523 14 17 14H15C14.4477 14 14 13.5523 14 13V7C14 6.44772 14.4477 6 15 6H17C17.5523 6 18 6.44772 18 7V13Z"/></svg>Trello Tracker 2`;
                tBadge.title = "Connected to track Trello Tracker 2";
                tBadge.style.background = 'rgba(156, 39, 176, 0.15)';
                tBadge.style.color = '#7B1FA2';
                tBadge.style.border = '1px solid rgba(156, 39, 176, 0.3)';
            } else if (list.trackerType === 'trello3') {
                tBadge.innerHTML = `<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" style="margin-right:4px; margin-bottom:-1px;"><path d="M19 3H5C3.89543 3 3 3.89543 3 5V19C3 20.1046 3.89543 21 5 21H19C20.1046 21 21 20.1046 21 19V5C21 3.89543 20.1046 3 19 3ZM10 17C10 17.5523 9.55228 18 9 18H7C6.44772 18 6 17.5523 6 17V7C6 6.44772 6.44772 6 7 6H9C9.55228 6 10 6.44772 10 7V17ZM18 13C18 13.5523 17.5523 14 17 14H15C14.4477 14 14 13.5523 14 13V7C14 6.44772 14.4477 6 15 6H17C17.5523 6 18 6.44772 18 7V13Z"/></svg>Trello Tracker 3`;
                tBadge.title = "Connected to track Trello Tracker 3";
                tBadge.style.background = 'rgba(0, 188, 212, 0.15)';
                tBadge.style.color = '#00838F';
                tBadge.style.border = '1px solid rgba(0, 188, 212, 0.3)';
            } else {
                tBadge.innerHTML = `<svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" style="margin-right:4px; margin-bottom:-1px;"><path d="M19 3H5C3.89543 3 3 3.89543 3 5V19C3 20.1046 3.89543 21 5 21H19C20.1046 21 21 20.1046 21 19V5C21 3.89543 20.1046 3 19 3ZM10 17C10 17.5523 9.55228 18 9 18H7C6.44772 18 6 17.5523 6 17V7C6 6.44772 6.44772 6 7 6H9C9.55228 6 10 6.44772 10 7V17ZM18 13C18 13.5523 17.5523 14 17 14H15C14.4477 14 14 13.5523 14 13V7C14 6.44772 14.4477 6 15 6H17C17.5523 6 18 6.44772 18 7V13Z"/></svg>Trello Tracker`;
                tBadge.title = "Connected natively to Trello";
                tBadge.style.background = 'rgba(12, 102, 228, 0.08)';
                tBadge.style.color = '#0c66e4';
                tBadge.style.border = '1px solid rgba(12, 102, 228, 0.2)';
            }
            
            tBadge.style.fontSize = '10px';
            tBadge.style.textTransform = 'uppercase';
            tBadge.style.letterSpacing = '0.5px';
            tBadge.style.fontWeight = '700';
            tBadge.style.padding = '4px 8px';
            tBadge.style.borderRadius = '12px';
            tBadge.style.marginTop = '2px';
            tBadge.style.display = 'inline-flex';
            tBadge.style.alignItems = 'center';
            tBadge.style.alignSelf = 'center';
            rightControls.appendChild(tBadge);
        }
        
        if (list.trelloTasksListId || list.trelloTasks2ListId) {
            const tBadge = document.createElement('span');
            tBadge.innerHTML = `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px; margin-bottom:-1px;"><path d="M9 11l3 3L22 4"></path><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg>Trello Tasks`;
            tBadge.title = "Connected as a Trello Tasks list";
            tBadge.style.background = 'rgba(9, 30, 66, 0.08)';
            tBadge.style.color = '#5e6c84';
            tBadge.style.border = '1px solid rgba(9, 30, 66, 0.2)';
            tBadge.style.fontSize = '10px';
            tBadge.style.textTransform = 'uppercase';
            tBadge.style.letterSpacing = '0.5px';
            tBadge.style.fontWeight = '700';
            tBadge.style.padding = '4px 8px';
            tBadge.style.borderRadius = '12px';
            tBadge.style.marginTop = '2px';
            tBadge.style.display = 'inline-flex';
            tBadge.style.alignItems = 'center';
            tBadge.style.alignSelf = 'center';
            rightControls.appendChild(tBadge);
        }
        listContainer.appendChild(header);
        
        let listTotalValue = 0;
        let showListTotal = false;

        if (list.pipedriveStageId || list.isMoneySmelling || list.isNewClients) {
            showListTotal = true;
            list.cards.forEach(c => {
                if (c.isPipedrive && c.pipedriveData && c.pipedriveData.value) {
                    listTotalValue += Number(c.pipedriveData.value);
                } else if (!c.isPipedrive && c.dealValue) {
                    listTotalValue += Number(c.dealValue);
                }
            });
        }

        if (showListTotal && listTotalValue > 0) {
            const listTotalHeader = document.createElement('div');
            listTotalHeader.style.padding = "0px 16px 12px 16px";
            listTotalHeader.style.fontSize = "12px";
            listTotalHeader.style.fontWeight = "700";
            listTotalHeader.style.color = "#00875A";
            listTotalHeader.style.letterSpacing = "0.5px";
            listTotalHeader.style.display = "flex";
            listTotalHeader.style.alignItems = "center";
            listTotalHeader.innerHTML = `
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1124.14 1256.39" style="width: 1.2em; height: 1.2em; margin-right: 6px; display: inline-block; flex-shrink: 0;">
                    <path fill="currentColor" d="M699.62,1113.02h0c-20.06,44.48-33.32,92.75-38.4,143.37l424.51-90.24c20.06-44.47,33.31-92.75,38.4-143.37l-424.51,90.24Z"></path>
                    <path fill="currentColor" d="M1085.73,895.8c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.33v-135.2l292.27-62.11c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.27V66.13c-50.67,28.45-95.67,66.32-132.25,110.99v403.35l-132.25,28.11V0c-50.67,28.44-95.67,66.32-132.25,110.99v525.69l-295.91,62.88c-20.06,44.47-33.33,92.75-38.42,143.37l334.33-71.05v170.26l-358.3,76.14c-20.06,44.47-33.32,92.75-38.4,143.37l375.04-79.7c30.53-6.35,56.77-24.4,73.83-49.24l68.78-101.97v-.02c7.14-10.55,11.3-23.27,11.3-36.97v-149.98l132.25-28.11v270.4l424.53-90.28Z"></path>
                </svg>
                TOTAL: ${listTotalValue.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
            `;
            listContainer.appendChild(listTotalHeader);
        }


        const edges = ['top', 'right', 'bottom', 'left'];
        edges.forEach(edge => {
            const port = document.createElement('div');
            port.className = `board-port port-${edge}`;
            port.dataset.listId = list.id;
            port.dataset.edge = edge;
            
            port.onmousedown = (e) => {
                e.stopPropagation();
                e.preventDefault();
                
                isGlobalDragging = true;
                const sourceInfo = getPortInfo(listContainer, edge, false);
                const ghostPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
                ghostPath.setAttribute('stroke', '#0c66e4');
                ghostPath.setAttribute('stroke-width', '3');
                ghostPath.setAttribute('stroke-dasharray', '5,5');
                ghostPath.setAttribute('fill', 'none');
                ghostPath.style.pointerEvents = 'none'; 
                
                const initialTarget = { px: sourceInfo.px + sourceInfo.nx*40, py: sourceInfo.py + sourceInfo.ny*40, nx: -sourceInfo.nx, ny: -sourceInfo.ny };
                ghostPath.setAttribute('d', getBezierPath(sourceInfo, initialTarget));
                svgLayer.appendChild(ghostPath);
                
                const onMove = (moveEvt) => {
                    const rect = canvas.getBoundingClientRect();
                    const tx = ((moveEvt.clientX - rect.left) - activeBoard.camera.x) / activeBoard.camera.z;
                    const ty = ((moveEvt.clientY - rect.top) - activeBoard.camera.y) / activeBoard.camera.z;
                    
                    const dx = tx - sourceInfo.px;
                    const dy = ty - sourceInfo.py;
                    let targetNormal = { nx: 0, ny: 0 };
                    if (Math.abs(dx) > Math.abs(dy)) targetNormal.nx = dx > 0 ? -1 : 1;
                    else targetNormal.ny = dy > 0 ? -1 : 1;
                    
                    const targetInfo = { px: tx, py: ty, nx: targetNormal.nx, ny: targetNormal.ny };
                    ghostPath.setAttribute('d', getBezierPath(sourceInfo, targetInfo));
                };
                
                const onUp = (upEvt) => {
                    isGlobalDragging = false;
                    document.removeEventListener('mousemove', onMove);
                    document.removeEventListener('mouseup', onUp);
                    ghostPath.remove();
                    
                    const dropEl = document.elementFromPoint(upEvt.clientX, upEvt.clientY);
                    if (dropEl) {
                        const targetListContainer = dropEl.closest('.kanban-list');
                        if (targetListContainer) {
                            const targetListId = targetListContainer.dataset.id;
                            if (targetListId && targetListId !== list.id) {
                                const rect = targetListContainer.getBoundingClientRect();
                                const dists = {
                                    top: Math.abs(upEvt.clientY - rect.top),
                                    bottom: Math.abs(upEvt.clientY - rect.bottom),
                                    left: Math.abs(upEvt.clientX - rect.left),
                                    right: Math.abs(upEvt.clientX - rect.right)
                                };
                                const targetEdge = Object.keys(dists).reduce((a, b) => dists[a] < dists[b] ? a : b);
                                
                                if (!activeBoard.connections) activeBoard.connections = [];
                                const exists = activeBoard.connections.find(c => c.source === list.id && c.target === targetListId && c.sourcePort === edge && c.targetPort === targetEdge);
                                if (!exists) {
                                    activeBoard.connections.push({ source: list.id, target: targetListId, sourcePort: edge, targetPort: targetEdge });
                                    saveState();
                                    updateConnections();
                                }
                            }
                        }
                    }
                };
                
                document.addEventListener('mousemove', onMove);
                document.addEventListener('mouseup', onUp);
            };
            listContainer.appendChild(port);

            const hasTrelloTrackers = activeBoard.connections && activeBoard.connections.some(c => 
                c.source === list.id && c.sourcePort === edge && activeBoard.lists.find(l => l.id === c.target && l.trelloListId && l.trackerType !== 'ads' && l.trackerType !== 'ads2' && l.trackerType !== 'trelloSpeech' && l.trackerType !== 'trello3')
            );
            const hasTrelloSpeechTrackers = activeBoard.connections && activeBoard.connections.some(c => 
                c.source === list.id && c.sourcePort === edge && activeBoard.lists.find(l => l.id === c.target && l.trelloListId && l.trackerType === 'trelloSpeech')
            );
            const hasTrello3Trackers = activeBoard.connections && activeBoard.connections.some(c => 
                c.source === list.id && c.sourcePort === edge && activeBoard.lists.find(l => l.id === c.target && l.trelloListId && l.trackerType === 'trello3')
            );
            const hasAdsTrackers = activeBoard.connections && activeBoard.connections.some(c => 
                c.source === list.id && c.sourcePort === edge && activeBoard.lists.find(l => l.id === c.target && l.trelloListId && l.trackerType === 'ads')
            );
            const hasAds2Trackers = activeBoard.connections && activeBoard.connections.some(c => c.source === list.id && c.sourcePort === edge && activeBoard.lists.find(l => l.id === c.target && l.trelloListId && l.trackerType === 'ads2'));
            const hasPipedriveTrackers = activeBoard.connections && activeBoard.connections.some(c => 
                c.source === list.id && c.sourcePort === edge && activeBoard.lists.find(l => l.id === c.target && l.pipedriveStageId)
            );
            const hasClientHappinessTrackers = activeBoard.connections && activeBoard.connections.some(c => 
                c.source === list.id && c.sourcePort === edge && activeBoard.lists.find(l => l.id === c.target && l.isClientHappiness)
            );
            const hasMoneySmellingTrackers = activeBoard.connections && activeBoard.connections.some(c => 
                c.source === list.id && c.sourcePort === edge && activeBoard.lists.find(l => l.id === c.target && l.isMoneySmelling)
            );
            const hasNewClientsTrackers = activeBoard.connections && activeBoard.connections.some(c => 
                c.source === list.id && c.sourcePort === edge && activeBoard.lists.find(l => l.id === c.target && l.isNewClients)
            );
            
            const hasTrackersOnEdge = hasTrelloTrackers || hasTrelloSpeechTrackers || hasTrello3Trackers || hasAdsTrackers || hasAds2Trackers || hasPipedriveTrackers || hasClientHappinessTrackers || hasMoneySmellingTrackers || hasNewClientsTrackers;
            
            if (hasTrackersOnEdge) {
                const toggleBtn = document.createElement('div');
                toggleBtn.className = `port-toggle port-toggle-${edge}`;
                
                if (!list.collapsedEdges) list.collapsedEdges = [];
                const isCollapsed = list.collapsedEdges.includes(edge);
                
                let iconsHtml = '';
                
                if (!list.collapsedEdges) list.collapsedEdges = [];
                // Migrate legacy all-edge collapse state to granular state if needed
                if (list.collapsedEdges.includes(edge)) {
                    list.collapsedEdges = list.collapsedEdges.filter(e => e !== edge);
                    if (hasClientHappinessTrackers) list.collapsedEdges.push(`${edge}:clientHappiness`);
                    if (hasMoneySmellingTrackers) list.collapsedEdges.push(`${edge}:moneySmelling`);
                    if (hasNewClientsTrackers) list.collapsedEdges.push(`${edge}:newClients`);
                    if (hasPipedriveTrackers) list.collapsedEdges.push(`${edge}:pipedrive`);
                    if (hasTrelloTrackers) list.collapsedEdges.push(`${edge}:trello`);
                    if (hasTrelloSpeechTrackers) list.collapsedEdges.push(`${edge}:trelloSpeech`);
                    if (hasTrello3Trackers) list.collapsedEdges.push(`${edge}:trello3`);
                }
                
                list.edgeOrder = list.edgeOrder || {};
                const userOrder = list.edgeOrder[edge] || ['clientHappiness', 'moneySmelling', 'newClients', 'pipedrive', 'trello', 'trello3', 'trelloSpeech', 'ads', 'ads2'];
                const edgeDict = {};
                
                if (hasClientHappinessTrackers) {
                    const isChCollapsed = list.collapsedEdges.includes(`${edge}:clientHappiness`);
                    const dropAttr = `ondragover="event.preventDefault();" ondrop="if(window.handleToggleReorder) window.handleToggleReorder(event, '${list.id}', '${edge}', 'clientHappiness');"`;
                    if (isChCollapsed) {
                        edgeDict['clientHappiness'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-ch', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="clientHappiness" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 2px 4px rgba(0,0,0,0.4)); transform: scale(1.1); margin-top:2px;">
                                <circle cx="12" cy="12" r="10" fill="#FFCA28" stroke="#F57F17" stroke-width="1.5"/>
                                <circle cx="8.5" cy="9" r="1.5" fill="#4E342E"/>
                                <circle cx="15.5" cy="9" r="1.5" fill="#4E342E"/>
                                <path d="M7 13.5 Q12 18.5 17 13.5" fill="none" stroke="#4E342E" stroke-width="2" stroke-linecap="round"/>
                            </svg>
                        </div>`;
                    } else {
                        edgeDict['clientHappiness'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-ch', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="clientHappiness" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 0px 12px rgba(255, 202, 40, 0.9)); transform: scale(1.1); margin-top:-2px;">
                                <circle cx="12" cy="12" r="10" fill="#FFE082" stroke="#FF8F00" stroke-width="1.5"/>
                                <circle cx="8.5" cy="9" r="1.5" fill="#4E342E"/>
                                <circle cx="15.5" cy="9" r="1.5" fill="#4E342E"/>
                                <path d="M7 13 Q12 19.5 17 13" fill="none" stroke="#4E342E" stroke-width="2.5" stroke-linecap="round"/>
                                <ellipse cx="6" cy="12" rx="1.5" ry="1" fill="#FF8A65" opacity="0.6"/>
                                <ellipse cx="18" cy="12" rx="1.5" ry="1" fill="#FF8A65" opacity="0.6"/>
                            </svg>
                        </div>`;
                    }
                }
                
                if (hasMoneySmellingTrackers) {
                    const isMsCollapsed = list.collapsedEdges.includes(`${edge}:moneySmelling`);
                    const dropAttr = `ondragover="event.preventDefault();" ondrop="if(window.handleToggleReorder) window.handleToggleReorder(event, '${list.id}', '${edge}', 'moneySmelling');"`;
                    if (isMsCollapsed) {
                        edgeDict['moneySmelling'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-ms', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="moneySmelling" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 2px 4px rgba(0,0,0,0.4)); transform: scale(1.1); margin-top:2px;">
                                <circle cx="12" cy="12" r="10" fill="#2E7D32" stroke="#1B5E20" stroke-width="1.5"/>
                                <g transform="translate(2.4, 2.4) scale(0.8)">
                                    <path d="M11.8 10.9c-2.27-.59-3-1.2-3-2.15 0-1.09 1.01-1.85 2.7-1.85 1.78 0 2.44.85 2.5 2.1h2.21c-.07-1.72-1.12-3.3-3.21-3.81V3h-3v2.16c-1.94.42-3.5 1.68-3.5 3.61 0 2.31 1.91 3.46 4.7 4.13 2.5.6 3 1.48 3 2.41 0 .69-.49 1.79-2.7 1.79-2.06 0-2.87-.92-2.98-2.1h-2.2c.12 2.19 1.76 3.42 3.68 3.83V21h3v-2.15c1.95-.37 3.5-1.5 3.5-3.55 0-2.84-2.43-3.81-4.7-4.4z" fill="#FFFFFF"/>
                                </g>
                            </svg>
                        </div>`;
                    } else {
                        edgeDict['moneySmelling'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-ms', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="moneySmelling" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 0px 12px rgba(76, 175, 80, 0.9)); transform: scale(1.1); margin-top:-2px;">
                                <circle cx="12" cy="12" r="10" fill="#4CAF50" stroke="#2E7D32" stroke-width="1.5"/>
                                <g transform="translate(2.4, 2.4) scale(0.8)">
                                    <path d="M11.8 10.9c-2.27-.59-3-1.2-3-2.15 0-1.09 1.01-1.85 2.7-1.85 1.78 0 2.44.85 2.5 2.1h2.21c-.07-1.72-1.12-3.3-3.21-3.81V3h-3v2.16c-1.94.42-3.5 1.68-3.5 3.61 0 2.31 1.91 3.46 4.7 4.13 2.5.6 3 1.48 3 2.41 0 .69-.49 1.79-2.7 1.79-2.06 0-2.87-.92-2.98-2.1h-2.2c.12 2.19 1.76 3.42 3.68 3.83V21h3v-2.15c1.95-.37 3.5-1.5 3.5-3.55 0-2.84-2.43-3.81-4.7-4.4z" fill="#FFFFFF"/>
                                </g>
                            </svg>
                        </div>`;
                    }
                }

                if (hasNewClientsTrackers) {
                    const isNcCollapsed = list.collapsedEdges.includes(`${edge}:newClients`);
                    const dropAttr = `ondragover="event.preventDefault();" ondrop="if(window.handleToggleReorder) window.handleToggleReorder(event, '${list.id}', '${edge}', 'newClients');"`;
                    if (isNcCollapsed) {
                        edgeDict['newClients'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-nc', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="newClients" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 2px 4px rgba(0,0,0,0.4)); transform: scale(1.1); margin-top:2px;">
                                <circle cx="12" cy="12" r="10" fill="#1b8859" stroke="#126340" stroke-width="1.5"/>
                                <path d="M12 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm-5 7a5 5 0 0 1 10 0" fill="none" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
                            </svg>
                        </div>`;
                    } else {
                        edgeDict['newClients'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-nc', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="newClients" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 0px 12px rgba(34, 160, 107, 0.9)); transform: scale(1.1); margin-top:-2px;">
                                <circle cx="12" cy="12" r="10" fill="#22a06b" stroke="#1b8859" stroke-width="1.5"/>
                                <path d="M12 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm-5 7a5 5 0 0 1 10 0" fill="none" stroke="#FFFFFF" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
                            </svg>
                        </div>`;
                    }
                }
                
                if (hasPipedriveTrackers) {
                    const isPdCollapsed = list.collapsedEdges.includes(`${edge}:pipedrive`);
                    const dropAttr = `ondragover="event.preventDefault();" ondrop="if(window.handleToggleReorder) window.handleToggleReorder(event, '${list.id}', '${edge}', 'pipedrive');"`;
                    if (isPdCollapsed) {
                        edgeDict['pipedrive'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-pd', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="pipedrive" width="32" height="32" viewBox="0 0 100 100" style="filter: drop-shadow(0 2px 4px rgba(0,0,0,0.4)); transform: scale(1.2); margin-top:2px;">
                                <text x="50" y="80" font-family="Arial, Helvetica, sans-serif" font-weight="900" font-size="90" fill="#ffffff" stroke="#26292c" stroke-width="4" text-anchor="middle" letter-spacing="-2">p</text>
                            </svg>
                        </div>`;
                    } else {
                        edgeDict['pipedrive'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-pd', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="pipedrive" width="32" height="32" viewBox="0 0 100 100" style="filter: drop-shadow(0 0px 12px rgba(34, 197, 94, 0.9)); transform: scale(1.2); margin-top:-2px;">
                                <text x="50" y="80" font-family="Arial, Helvetica, sans-serif" font-weight="900" font-size="90" fill="#ffffff" stroke="#26292c" stroke-width="4" text-anchor="middle" letter-spacing="-2">p</text>
                            </svg>
                        </div>`;
                    }
                }
                
                if (hasTrelloTrackers) {
                    const isTlCollapsed = list.collapsedEdges.includes(`${edge}:trello`);
                    const dropAttr = `ondragover="event.preventDefault();" ondrop="if(window.handleToggleReorder) window.handleToggleReorder(event, '${list.id}', '${edge}', 'trello');"`;
                    const chestId = `clip-${list.id}-${edge}`;
                    
                    if (isTlCollapsed) {
                        edgeDict['trello'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-trello', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="trello" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 4px 6px rgba(0,0,0,0.5)); transform: scale(1.1);">
                                <defs><clipPath id="${chestId}"><path d="M3 10 C3 3 21 3 21 10 Z"/></clipPath></defs>
                                <path d="M3 10 L21 10 L21 20 C21 21.1 20.1 22 19 22 L5 22 C3.9 22 3 21.1 3 20 Z" fill="#6D4C41" stroke="#3E2723" stroke-width="1.5" stroke-linejoin="round"/>
                                <rect x="5.5" y="10" width="3.5" height="12" fill="#FFC107" stroke="#FF8F00" stroke-width="1"/>
                                <rect x="15" y="10" width="3.5" height="12" fill="#FFC107" stroke="#FF8F00" stroke-width="1"/>
                                <path d="M3 10 C3 3 21 3 21 10 Z" fill="#795548"/>
                                <rect x="5.5" y="3" width="3.5" height="7" fill="#FFC107" stroke="#FF8F00" stroke-width="1" clip-path="url(#${chestId})"/>
                                <rect x="15" y="3" width="3.5" height="7" fill="#FFC107" stroke="#FF8F00" stroke-width="1" clip-path="url(#${chestId})"/>
                                <path d="M3 10 C3 3 21 3 21 10 Z" fill="none" stroke="#3E2723" stroke-width="1.5"/>
                                <path d="M4 7 Q12 5 20 7" fill="none" stroke="#5D4037" stroke-width="1.5" clip-path="url(#${chestId})"/>
                                <rect x="10" y="8" width="4" height="5" rx="1.5" fill="#FFD54F" stroke="#F57F17" stroke-width="1.5"/>
                                <circle cx="12" cy="10" r="1" fill="#3E2723"/>
                                <path d="M11.5 10 L11.5 11.5 L12.5 11.5 L12.5 10 Z" fill="#3E2723"/>
                            </svg>
                        </div>`;
                    } else {
                        edgeDict['trello'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-trello', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="trello" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 2px 8px rgba(255,215,0,0.7)); transform: scale(1.1);">
                                <path d="M3 12 L21 12 L21 20 C21 21.1 20.1 22 19 22 L5 22 C3.9 22 3 21.1 3 20 Z" fill="#6D4C41" stroke="#3E2723" stroke-width="1.5" stroke-linejoin="round"/>
                                <rect x="5.5" y="12" width="3.5" height="10" fill="#FFC107" stroke="#FF8F00" stroke-width="1"/>
                                <rect x="15" y="12" width="3.5" height="10" fill="#FFC107" stroke="#FF8F00" stroke-width="1"/>
                                <ellipse cx="12" cy="12" rx="9" ry="3" fill="#3E2723"/>
                                <ellipse cx="12" cy="11.5" rx="7" ry="2" fill="#FFE082" />
                                <path d="M5 11.5 Q12 -5 19 11.5 Z" fill="#FFF59D" opacity="0.6"/>
                                <path d="M8 11.5 Q12 -2 16 11.5 Z" fill="#FFFFFF" opacity="0.8"/>
                                <path d="M3 11 C3 8 21 8 21 11 L19 5 C19 1 5 1 5 5 Z" fill="#795548" stroke="#3E2723" stroke-width="1.5" stroke-linejoin="round"/>
                                <path d="M3 11 C3 8 21 8 21 11" fill="none" stroke="#5D4037" stroke-width="1"/>
                                <path d="M6 10.5 L6.5 5.5" fill="none" stroke="#FFC107" stroke-width="3"/>
                                <path d="M18 10.5 L17.5 5.5" fill="none" stroke="#FFC107" stroke-width="3"/>
                                <rect x="10" y="12" width="4" height="3" rx="1.5" fill="#FFD54F" stroke="#F57F17" stroke-width="1.5"/>
                            </svg>
                        </div>`;
                    }
                }
                
                if (hasTrello3Trackers) {
                    const isT3Collapsed = list.collapsedEdges.includes(`${edge}:trello3`);
                    const dropAttr = `ondragover="event.preventDefault();" ondrop="if(window.handleToggleReorder) window.handleToggleReorder(event, '${list.id}', '${edge}', 'trello3');"`;
                    const chestId = `clip-${list.id}-${edge}-t3`;
                    
                    if (isT3Collapsed) {
                        edgeDict['trello3'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-trello3', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="trello3" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 4px 6px rgba(0,0,0,0.5)); transform: scale(1.1);">
                                <defs><clipPath id="${chestId}"><path d="M3 10 C3 3 21 3 21 10 Z"/></clipPath></defs>
                                <path d="M3 10 L21 10 L21 20 C21 21.1 20.1 22 19 22 L5 22 C3.9 22 3 21.1 3 20 Z" fill="#6D4C41" stroke="#3E2723" stroke-width="1.5" stroke-linejoin="round"/>
                                <rect x="5.5" y="10" width="3.5" height="12" fill="#FFC107" stroke="#FF8F00" stroke-width="1"/>
                                <rect x="15" y="10" width="3.5" height="12" fill="#FFC107" stroke="#FF8F00" stroke-width="1"/>
                                <path d="M3 10 C3 3 21 3 21 10 Z" fill="#795548"/>
                                <rect x="5.5" y="3" width="3.5" height="7" fill="#FFC107" stroke="#FF8F00" stroke-width="1" clip-path="url(#${chestId})"/>
                                <rect x="15" y="3" width="3.5" height="7" fill="#FFC107" stroke="#FF8F00" stroke-width="1" clip-path="url(#${chestId})"/>
                                <path d="M3 10 C3 3 21 3 21 10 Z" fill="none" stroke="#3E2723" stroke-width="1.5"/>
                                <path d="M4 7 Q12 5 20 7" fill="none" stroke="#5D4037" stroke-width="1.5" clip-path="url(#${chestId})"/>
                                <rect x="10" y="8" width="4" height="5" rx="1.5" fill="#FFD54F" stroke="#F57F17" stroke-width="1.5"/>
                                <circle cx="12" cy="10" r="1" fill="#3E2723"/>
                                <path d="M11.5 10 L11.5 11.5 L12.5 11.5 L12.5 10 Z" fill="#3E2723"/>
                            </svg>
                        </div>`;
                    } else {
                        edgeDict['trello3'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-trello3', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="trello3" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 2px 8px rgba(255,215,0,0.7)); transform: scale(1.1);">
                                <path d="M3 12 L21 12 L21 20 C21 21.1 20.1 22 19 22 L5 22 C3.9 22 3 21.1 3 20 Z" fill="#6D4C41" stroke="#3E2723" stroke-width="1.5" stroke-linejoin="round"/>
                                <rect x="5.5" y="12" width="3.5" height="10" fill="#FFC107" stroke="#FF8F00" stroke-width="1"/>
                                <rect x="15" y="12" width="3.5" height="10" fill="#FFC107" stroke="#FF8F00" stroke-width="1"/>
                                <ellipse cx="12" cy="12" rx="9" ry="3" fill="#3E2723"/>
                                <ellipse cx="12" cy="11.5" rx="7" ry="2" fill="#FFE082" />
                                <path d="M5 11.5 Q12 -5 19 11.5 Z" fill="#FFF59D" opacity="0.6"/>
                                <path d="M8 11.5 Q12 -2 16 11.5 Z" fill="#FFFFFF" opacity="0.8"/>
                                <path d="M3 11 C3 8 21 8 21 11 L19 5 C19 1 5 1 5 5 Z" fill="#795548" stroke="#3E2723" stroke-width="1.5" stroke-linejoin="round"/>
                                <path d="M3 11 C3 8 21 8 21 11" fill="none" stroke="#5D4037" stroke-width="1"/>
                                <path d="M6 10.5 L6.5 5.5" fill="none" stroke="#FFC107" stroke-width="3"/>
                                <path d="M18 10.5 L17.5 5.5" fill="none" stroke="#FFC107" stroke-width="3"/>
                                <rect x="10" y="12" width="4" height="3" rx="1.5" fill="#FFD54F" stroke="#F57F17" stroke-width="1.5"/>
                            </svg>
                        </div>`;
                    }
                }
                
                if (hasTrelloSpeechTrackers) {
                    const isTsCollapsed = list.collapsedEdges.includes(`${edge}:trelloSpeech`);
                    const dropAttr = `ondragover="event.preventDefault();" ondrop="if(window.handleToggleReorder) window.handleToggleReorder(event, '${list.id}', '${edge}', 'trelloSpeech');"`;
                    
                    if (isTsCollapsed) {
                        edgeDict['trelloSpeech'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-trello-speech', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="trelloSpeech" width="28" height="28" viewBox="0 0 24 24" style="filter: drop-shadow(0 4px 6px rgba(0,0,0,0.5)); background: rgba(156, 39, 176, 0.8); border-radius: 6px; border: 2px solid #7B1FA2; margin-top: 3px;">
                                <circle cx="12" cy="12" r="10" fill="transparent"/>
                                <line x1="12" y1="6" x2="12" y2="18" stroke="#fff" stroke-width="3" stroke-linecap="round"></line>
                                <line x1="6" y1="6" x2="18" y2="6" stroke="#fff" stroke-width="3" stroke-linecap="round"></line>
                            </svg>
                        </div>`;
                    } else {
                        edgeDict['trelloSpeech'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-trello-speech', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="trelloSpeech" width="28" height="28" viewBox="0 0 24 24" style="filter: drop-shadow(0 2px 8px rgba(156, 39, 176, 0.7)); background: #9C27B0; border-radius: 6px; border: 2px solid #7B1FA2; margin-top: 3px;">
                                <circle cx="12" cy="12" r="10" fill="transparent"/>
                                <line x1="12" y1="6" x2="12" y2="18" stroke="#fff" stroke-width="3" stroke-linecap="round"></line>
                                <line x1="6" y1="6" x2="18" y2="6" stroke="#fff" stroke-width="3" stroke-linecap="round"></line>
                            </svg>
                        </div>`;
                    }
                }
                
                if (hasAdsTrackers) {
                    const isAdsCollapsed = list.collapsedEdges.includes(`${edge}:ads`);
                    const dropAttr = `ondragover="event.preventDefault();" ondrop="if(window.handleToggleReorder) window.handleToggleReorder(event, '${list.id}', '${edge}', 'ads');"`;
                    if (isAdsCollapsed) {
                        edgeDict['ads'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-ads', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="ads" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 4px 6px rgba(0,0,0,0.5)); transform: scale(1.1);">
                                <circle cx="12" cy="12" r="10" fill="#00838F" stroke="#004D40" stroke-width="1.5"/>
                                <path d="M7 15 L11 11 L14 14 L18 10" fill="none" stroke="#18FFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                                <polyline points="15 10 18 10 18 13" fill="none" stroke="#18FFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                                <circle cx="7" cy="15" r="1.5" fill="#FFFFFF"/>
                                <circle cx="11" cy="11" r="1.5" fill="#FFFFFF"/>
                                <circle cx="14" cy="14" r="1.5" fill="#FFFFFF"/>
                                <circle cx="18" cy="10" r="1.5" fill="#FFFFFF"/>
                            </svg>
                        </div>`;
                    } else {
                        edgeDict['ads'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-ads', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="ads" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 2px 8px rgba(0, 229, 255, 0.7)); transform: scale(1.1);">
                                <circle cx="12" cy="12" r="11" fill="none" stroke="#00E5FF" stroke-width="1" stroke-dasharray="2 2" opacity="0.8"/>
                                <circle cx="12" cy="12" r="9" fill="#006064" stroke="#00251A" stroke-width="1.5"/>
                                <path d="M7 14 L11 10 L14 13 L18 8" fill="none" stroke="#18FFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                                <polyline points="15 8 18 8 18 11" fill="none" stroke="#18FFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                                <circle cx="18" cy="8" r="1.5" fill="#FFFFFF"/>
                            </svg>
                        </div>`;
                    }
                }
                
                if (hasAds2Trackers) {
                    const isAdsCollapsed = list.collapsedEdges.includes(`${edge}:ads2`);
                    const dropAttr = `ondragover="event.preventDefault();" ondrop="if(window.handleToggleReorder) window.handleToggleReorder(event, '${list.id}', '${edge}', 'ads');"`;
                    if (isAdsCollapsed) {
                        edgeDict['ads2'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-ads2', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="ads2" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 4px 6px rgba(0,0,0,0.5)); transform: scale(1.1);">
                                <circle cx="12" cy="12" r="10" fill="#00838F" stroke="#004D40" stroke-width="1.5"/>
                                <path d="M7 15 L11 11 L14 14 L18 10" fill="none" stroke="#18FFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                                <polyline points="15 10 18 10 18 13" fill="none" stroke="#18FFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                                <circle cx="7" cy="15" r="1.5" fill="#FFFFFF"/>
                                <circle cx="11" cy="11" r="1.5" fill="#FFFFFF"/>
                                <circle cx="14" cy="14" r="1.5" fill="#FFFFFF"/>
                                <circle cx="18" cy="10" r="1.5" fill="#FFFFFF"/>
                            </svg>
                        </div>`;
                    } else {
                        edgeDict['ads2'] = `<div ${dropAttr} draggable="true" ondragstart="event.stopPropagation(); event.dataTransfer.setData('application/x-transfer-ads2', '${list.id}'); event.dataTransfer.effectAllowed='move';" style="cursor:inherit; display:inline-flex; align-items:center; justify-content:center;">
                            <svg data-tracker-type="ads2" width="32" height="32" viewBox="0 0 24 24" style="filter: drop-shadow(0 2px 8px rgba(0, 229, 255, 0.7)); transform: scale(1.1);">
                                <circle cx="12" cy="12" r="11" fill="none" stroke="#00E5FF" stroke-width="1" stroke-dasharray="2 2" opacity="0.8"/>
                                <circle cx="12" cy="12" r="9" fill="#006064" stroke="#00251A" stroke-width="1.5"/>
                                <path d="M7 14 L11 10 L14 13 L18 8" fill="none" stroke="#18FFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                                <polyline points="15 8 18 8 18 11" fill="none" stroke="#18FFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                                <circle cx="18" cy="8" r="1.5" fill="#FFFFFF"/>
                            </svg>
                        </div>`;
                    }
                }
                
                userOrder.forEach(type => {
                    if (edgeDict[type]) {
                        iconsHtml += edgeDict[type];
                        delete edgeDict[type];
                    }
                });
                
                Object.values(edgeDict).forEach(htmlStr => iconsHtml += htmlStr);
                const getTargs = (sId, sEdge, targetSet) => {
                    if(!activeBoard.connections) return;
                    activeBoard.connections.forEach(c => {
                        if(c.source === sId && (sEdge === null || c.sourcePort === sEdge)) {
                            if(!targetSet.has(c.target)){
                                targetSet.add(c.target);
                                getTargs(c.target, null, targetSet);
                            }
                        }
                    });
                };
                
                toggleBtn.innerHTML = iconsHtml;
                toggleBtn.title = 'Toggle Trackers';
                toggleBtn.onmousedown = (e) => e.stopPropagation();
                if(toggleBtn) toggleBtn.onclick = (e) => {
                    e.stopPropagation();
                    const svgNode = e.target.closest('svg');
                    if (!svgNode) return;
                    
                    const tType = svgNode.getAttribute('data-tracker-type');
                    if (!tType) return;
                    
                    const collapseKey = `${edge}:${tType}`;
                    const willCollapse = !list.collapsedEdges.includes(collapseKey);
                    
                    // Filter exact targets for this clicked tracker type
                    const specificTargets = new Set();
                    activeBoard.connections.forEach(c => {
                        if(c.source === list.id && c.sourcePort === edge) {
                            const tl = activeBoard.lists.find(l => l.id === c.target);
                            if (!tl) return;
                            
                            let matches = false;
                            if (tType === 'clientHappiness' && tl.isClientHappiness) matches = true;
                            if (tType === 'moneySmelling' && tl.isMoneySmelling) matches = true;
                            if (tType === 'newClients' && tl.isNewClients) matches = true;
                            if (tType === 'pipedrive' && tl.pipedriveStageId) matches = true;
                            if (tType === 'trelloSpeech' && tl.trackerType === 'trelloSpeech') matches = true;
                            if (tType === 'trello3' && tl.trackerType === 'trello3') matches = true;
                            if (tType === 'trello' && (tl.trelloTasksListId || tl.trelloTasks2ListId || tl.trelloBoardId || tl.trelloListId) && tl.trackerType !== 'ads' && tl.trackerType !== 'ads2' && tl.trackerType !== 'trelloSpeech' && tl.trackerType !== 'trello3') matches = true;
                            if (tType === 'ads' && tl.trackerType === 'ads') matches = true;
                            
                            if (matches) {
                                specificTargets.add(c.target);
                                getTargs(c.target, null, specificTargets);
                            }
                        }
                    });

                    // Pinpoint the exact visual icon to use as an animation origin/destination
                    const sRect = svgNode.getBoundingClientRect();
                    const cRect = canvasContent.getBoundingClientRect();
                    const iconX = (sRect.left + (sRect.width / 2) - cRect.left) / activeBoard.camera.z;
                    const iconY = (sRect.top + (sRect.height / 2) - cRect.top) / activeBoard.camera.z;

                    // Build organic DOM smooth animation sequence just for SVG
                    const animateFlow = (hideConns = false) => {
                        window.animatingConnIds = window.animatingConnIds || new Set();
                        if (!hideConns) {
                            specificTargets.forEach(tid => window.animatingConnIds.add(tid));
                        }
                        
                        let start = Date.now();
                        let fin = false;
                        const runFrame = () => {
                            if (!fin && Date.now() - start < 380) {
                                updateConnections();
                                requestAnimationFrame(runFrame);
                            } else if (!fin) {
                                fin = true;
                                if (!hideConns) {
                                    specificTargets.forEach(tid => window.animatingConnIds.delete(tid));
                                }
                                updateConnections();
                            }
                        };
                        requestAnimationFrame(runFrame);
                    };

                    if (willCollapse) {
                        list.collapsedEdges.push(collapseKey);
                        svgNode.style.transition = 'opacity 0.2s, filter 0.2s';
                        svgNode.style.opacity = '0.4';
                        svgNode.style.filter = 'none';
                        saveState();
                        
                        specificTargets.forEach(tid => {
                            const el = document.querySelector(`.kanban-list[data-id="${tid}"]`);
                            if (el) {
                                el.classList.add('hidden-list');
                                el.style.left = `${iconX - 160}px`;
                                el.style.top = `${iconY - (el.offsetHeight / 2)}px`;
                            }
                        });
                        
                        animateFlow(true);
                        setTimeout(() => render(), 360);
                    } else {
                        list.collapsedEdges = list.collapsedEdges.filter(st => st !== collapseKey);
                        svgNode.style.transition = 'opacity 0.2s, filter 0.2s';
                        svgNode.style.opacity = '0.8';
                        svgNode.style.filter = 'none';
                        saveState();
                        
                        if (typeof animatingOrigins !== 'undefined') {
                            animatingOrigins[list.id + '-' + edge] = { px: iconX, py: iconY, nx: 0, ny: 1 };
                        }

                        specificTargets.forEach(tid => animatingOutIds.add(tid));
                        render();
                        animateFlow();
                    }
                };
                listContainer.appendChild(toggleBtn);
            }
        });

        const pinnedListEl = document.createElement('div');
        pinnedListEl.className = 'pinned-list';
        pinnedListEl.dataset.listId = list.id;
        pinnedListEl.style.display = 'flex';
        pinnedListEl.style.flexDirection = 'column';
        pinnedListEl.style.gap = '8px';
        pinnedListEl.style.padding = '10px 12px 0 12px';
        pinnedListEl.style.marginBottom = '8px';
        pinnedListEl.style.maxHeight = '40vh';
        pinnedListEl.style.overflowY = 'auto';
        pinnedListEl.style.flexShrink = '0';

        const cardListEl = document.createElement('div');
        cardListEl.className = 'card-list';
        cardListEl.dataset.listId = list.id;
        
        if (window.isFilterFadingIn && (list.isClientHappiness || list.isMoneySmelling)) {
            cardListEl.style.opacity = '0';
            cardListEl.style.transform = 'translateY(-5px)';
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    cardListEl.style.transition = 'opacity 0.2s ease-out, transform 0.2s ease-out';
                    cardListEl.style.opacity = '1';
                    cardListEl.style.transform = 'translateY(0px)';
                });
            });
        }
        
        let trelloTasksBtnsContainer = null;
        if (list.trelloTasksListId || list.trelloTasks2ListId) {
            trelloTasksBtnsContainer = document.createElement('div');
            trelloTasksBtnsContainer.style.display = 'flex';
            trelloTasksBtnsContainer.style.flexDirection = 'row';
            trelloTasksBtnsContainer.style.gap = '2px';
            trelloTasksBtnsContainer.style.margin = '10px 4px 8px 4px';
            trelloTasksBtnsContainer.style.width = 'calc(100% - 8px)';
            
            const createToggleBtn = (taskIndex) => {
                const isTask2 = taskIndex === 2;
                const showBtn = document.createElement('button');
                showBtn.className = 'add-card-btn';
                showBtn.style.flex = '1';
                showBtn.style.margin = '0';
                showBtn.style.display = 'flex';
                showBtn.style.justifyContent = 'flex-start';
                showBtn.style.alignItems = 'center';
                showBtn.style.backgroundColor = 'transparent';
                showBtn.style.color = '#5e6c84';
                showBtn.style.fontWeight = '500';
                showBtn.style.fontSize = '14px';
                showBtn.style.padding = '8px 2px';
                showBtn.style.borderRadius = '8px';
                showBtn.style.transition = 'background-color 0.2s ease, color 0.2s ease';
                showBtn.style.minWidth = '0';
                
                showBtn.onmouseover = () => { showBtn.style.backgroundColor = '#091e4214'; showBtn.style.color = '#172b4d'; };
                showBtn.onmouseout = () => { showBtn.style.backgroundColor = 'transparent'; showBtn.style.color = '#5e6c84'; };
                
                const count = list.cards.filter(c => (isTask2 ? c.isTrelloTask2 : c.isTrelloTask) && !c.isPinned).length;
                const label = (list.trelloTasksListId && list.trelloTasks2ListId) ? `Tasks ${taskIndex}` : `Tasks`;
                
                window.expandedTrelloLists = window.expandedTrelloLists || new Set();
                const keyId = list.id + (isTask2 ? '_t2' : '_t1');
                
                const updateInner = () => {
                    const isExpanded = window.expandedTrelloLists.has(keyId);
                    if (isExpanded) {
                        showBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="margin-right:-2px;flex-shrink:0;"><path d="M18 15l-6-6-6 6"></path></svg><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Hide ${label} (${count})</span>`;
                    } else {
                        showBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="margin-right:-2px;flex-shrink:0;"><path d="M6 9l6 6 6-6"></path></svg><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Show ${label} (${count})</span>`;
                    }
                };
                showBtn._updateInner = updateInner;
                updateInner();
                
                showBtn.onclick = (e) => {
                    e.stopPropagation();
                    const wasExpanded = window.expandedTrelloLists.has(keyId);
                    
                    if (!wasExpanded) {
                        window.expandedTrelloLists.add(keyId);
                        const otherKeyId = list.id + (isTask2 ? '_t1' : '_t2');
                        window.expandedTrelloLists.delete(otherKeyId);
                    } else {
                        window.expandedTrelloLists.delete(keyId);
                    }
                    
                    window.highestZIndex = (window.highestZIndex || 1000) + 1;
                    listContainer.style.zIndex = window.highestZIndex;
                    
                    Array.from(trelloTasksBtnsContainer.children).forEach(btn => {
                        if (btn._updateInner) btn._updateInner();
                    });
                    
                    const task1Cards = cardListEl.querySelectorAll('.trello-task-card');
                    task1Cards.forEach(c => {
                        if (window.expandedTrelloLists.has(list.id + '_t1')) c.classList.remove('collapsed');
                        else c.classList.add('collapsed');
                    });
                    
                    const task2Cards = cardListEl.querySelectorAll('.trello-task2-card');
                    task2Cards.forEach(c => {
                        if (window.expandedTrelloLists.has(list.id + '_t2')) c.classList.remove('collapsed');
                        else c.classList.add('collapsed');
                    });
                    
                    const start = performance.now();
                    const animateConnections = (time) => {
                        if (typeof updateConnections === 'function') updateConnections();
                        if (time - start < 400) requestAnimationFrame(animateConnections);
                    };
                    requestAnimationFrame(animateConnections);
                };
                
                return showBtn;
            };

            if (list.trelloTasksListId) trelloTasksBtnsContainer.appendChild(createToggleBtn(1));
            if (list.trelloTasks2ListId) trelloTasksBtnsContainer.appendChild(createToggleBtn(2));
            
            const isAnyExpanded = window.expandedTrelloLists && (window.expandedTrelloLists.has(list.id + '_t1') || window.expandedTrelloLists.has(list.id + '_t2'));
            if (isAnyExpanded) listContainer.style.zIndex = Math.max(window.highestZIndex || 1000, 1000);
            else listContainer.style.zIndex = '10';
        }

        let cardsToRender = list.cards;
        if (activeBoard.isolateCardId) {
            cardsToRender = list.cards.filter(c => c.id === activeBoard.isolateCardId);
        } else if (list.isClientHappiness || list.isMoneySmelling || list.isNewClients) {
            let activeH = null, activeS = null;
            const h = activeBoard.happinessFilters || {};
            const s = activeBoard.serviceFilters || {};
            
            if (list.isClientHappiness && (h['clientHappiness'] || s['clientHappiness'])) { 
                activeH = h['clientHappiness']; activeS = s['clientHappiness']; 
            } else if (list.isMoneySmelling && (h['moneySmelling'] || s['moneySmelling'])) { 
                activeH = h['moneySmelling']; activeS = s['moneySmelling']; 
            } else if (list.isNewClients && (h['newClients'] || s['newClients'])) { 
                activeH = h['newClients']; activeS = s['newClients']; 
            }
            
            if (activeH || activeS) {
                cardsToRender = list.cards.filter(card => {
                    let match = true;
                    if (activeH) {
                        const color = (activeBoard.clientHappinessData && activeBoard.clientHappinessData[card.id]) ? activeBoard.clientHappinessData[card.id] : 'default';
                        match = match && color === activeH;
                    }
                    if (activeS) {
                        match = match && card.services && card.services.includes(activeS);
                    }
                    return match;
                });
            }
        } else if (effectiveFilters[list.id]) {
            cardsToRender = list.cards.filter(card => {
                const isCHContext = effectiveFilters[list.id].type === 'clientHappiness';
                let color = 'default';
                if (isCHContext) {
                    color = (activeBoard.clientHappinessData && activeBoard.clientHappinessData[card.id]) ? activeBoard.clientHappinessData[card.id] : 'default';
                } else {
                    color = (activeBoard.cardColors && activeBoard.cardColors[card.id]) ? activeBoard.cardColors[card.id] : 'default';
                }
                return color === effectiveFilters[list.id].value;
            });
        }
        
        // Removed the filter that hides non-skip cards from Premium Lists, allowing all cards to show.
        cardsToRender.forEach(card => {
            const cardEl = document.createElement('div');
            cardEl.className = 'card';
            cardEl.dataset.cardId = card.id;
            
            if (activeBoard.isolateCardId === card.id) {
                cardEl.style.boxShadow = '0 0 0 3px #0c66e4, 0 8px 24px rgba(12, 102, 228, 0.4)';
                cardEl.style.transform = 'scale(1.02)';
            }
            
            if (card.isTrelloTask) {
                cardEl.classList.add('trello-task-card');
                if ((!window.expandedTrelloLists || !window.expandedTrelloLists.has(list.id + '_t1')) && !card.isPinned) {
                    cardEl.classList.add('collapsed');
                }
            } else if (card.isTrelloTask2) {
                cardEl.classList.add('trello-task2-card');
                if ((!window.expandedTrelloLists || !window.expandedTrelloLists.has(list.id + '_t2')) && !card.isPinned) {
                    cardEl.classList.add('collapsed');
                }
            }
            
            if (card.color === 'red') {
                cardEl.style.borderLeft = '3px solid #ae2e24';
                cardEl.style.backgroundColor = '#fff2f0';
            } else if (card.color === 'green') {
                cardEl.style.borderLeft = '3px solid #22a06b';
                cardEl.style.backgroundColor = '#eaf2e3';
            } else if (card.color === 'yellow') {
                cardEl.style.borderLeft = '3px solid #b38600';
                cardEl.style.backgroundColor = 'rgba(245,205,71,0.15)';
            } else if (card.color === 'orange') {
                cardEl.style.borderLeft = '3px solid #e65100';
                cardEl.style.backgroundColor = 'rgba(255,152,0,0.15)';
            }
            
            if (card.isPipedrive) {
                if(cardEl) cardEl.onclick = () => openPipedriveActionModal(card.id, list.id);
            } else if (card.isTrelloTask) {
                if(cardEl) cardEl.onclick = () => openTrelloCardDetailsModal(card.id, list.id);
                if (!card.color || card.color === 'default') cardEl.style.borderLeft = '3px solid #5e6c84';
            } else if (!card.isTrello) {
                if (list.isMoneySmelling) {
                    if(cardEl) cardEl.onclick = () => openPipedriveActionModal(card.id, list.id);
                    cardEl.style.cursor = 'pointer';
                    // Since it opens PipedriveActionModal, maybe blue border like others:
                    if (!card.color || card.color === 'default') cardEl.style.borderLeft = '3px solid #00875A'; // Smell nice green!
                } else {
                    if(cardEl) cardEl.onclick = () => openTimerModal(card.id, list.id);
                }
            } else if (list.trackerType === 'ads' || list.trackerType === 'ads2') {
                if (!card.color || card.color === 'default') cardEl.style.borderLeft = '3px solid #0c66e4';
                cardEl.style.cursor = 'pointer';
                if(cardEl) cardEl.onclick = (e) => {
                    window.showAdsCardOptions(card, activeBoard, () => {
                        saveState();
                        render();
                    });
                };
            } else {
                if(cardEl) cardEl.onclick = () => openTrelloCardDetailsModal(card.id, list.id);
                if (!card.color || card.color === 'default') cardEl.style.borderLeft = '3px solid #0c66e4';
                cardEl.style.cursor = 'pointer';
            }

            let subWrap = null;
            const titleEl = document.createElement('div');
            titleEl.className = 'card-title';
            
            const leftCol = document.createElement('div');
            leftCol.style.flex = "1";
            leftCol.style.paddingRight = "8px";
            leftCol.style.display = "flex";
            leftCol.style.flexDirection = "column";
            leftCol.style.gap = "4px";
            
            const titleTextWrap = document.createElement('span');
            
            if (list.isPremium && card.labels && card.labels.length > 0) {
                const labelsToShow = card.labels; // Show all labels, not just 'skip'
                
                if (labelsToShow.length > 0) {
                    const labelsContainer = document.createElement('div');
                    labelsContainer.style.display = 'flex';
                    labelsContainer.style.flexWrap = 'wrap';
                    labelsContainer.style.gap = '4px';
                    labelsContainer.style.marginBottom = '6px';
                    
                    labelsToShow.forEach(lbl => {
                    const trelloColors = {
                        green: '#4bce97', yellow: '#e2b203', orange: '#faa53d', red: '#f87462',
                        purple: '#9f8fef', blue: '#579dff', sky: '#6cc3e0', lime: '#b3f1d0',
                        pink: '#e774bb', black: '#091e42'
                    };
                    
                    let resolvedColor = lbl.color;
                    if (resolvedColor && resolvedColor.includes('_')) {
                        resolvedColor = resolvedColor.split('_')[0]; // Handle 'green_dark', 'green_light', etc.
                    }
                    
                    const hex = trelloColors[resolvedColor] || trelloColors['green'];
                    const textColor = (resolvedColor === 'black' || resolvedColor === 'blue' || resolvedColor === 'purple' || resolvedColor === 'green' || resolvedColor === 'red' || resolvedColor === 'orange') ? '#fff' : '#172b4d';
                    
                    const lblSpan = document.createElement('span');
                    lblSpan.style.background = hex;
                    lblSpan.style.color = textColor;
                    lblSpan.style.padding = '2px 6px';
                    lblSpan.style.borderRadius = '4px';
                    lblSpan.style.fontSize = '11px';
                    lblSpan.style.fontWeight = '600';
                    lblSpan.textContent = lbl.name || '';
                    if (lblSpan.textContent) labelsContainer.appendChild(lblSpan);
                });
                titleTextWrap.appendChild(labelsContainer);
            }
        }
            
            const titleTextNode = document.createTextNode(card.title);
            titleTextWrap.appendChild(titleTextNode);
            
            titleTextWrap.style.lineHeight = "1.3";
            titleTextWrap.style.cursor = 'text';
            titleTextWrap.style.padding = '2px';
            titleTextWrap.style.margin = '-2px';
            titleTextWrap.style.borderRadius = '4px';
            titleTextWrap.style.transition = 'background 0.2s';
            titleTextWrap.style.outline = 'none';
            titleTextWrap.dir = 'auto';
            
            titleTextWrap.contentEditable = 'false';
            if(titleTextWrap) titleTextWrap.onclick = (e) => {
                e.stopPropagation();
                if (titleTextWrap.contentEditable !== 'true') {
                    titleTextWrap.contentEditable = 'true';
                    setTimeout(() => {
                        titleTextWrap.focus();
                        // Optional: Select text
                    }, 10);
                }
            };
            titleTextWrap.onfocus = () => {
                titleTextWrap.style.background = 'rgba(9, 30, 66, 0.08)';
                titleTextWrap.style.cursor = 'text';
            };
            titleTextWrap.onblur = async () => {
                titleTextWrap.contentEditable = 'false';
                titleTextWrap.style.background = '';
                titleTextWrap.style.cursor = 'pointer';
                const newTitle = titleTextWrap.textContent.trim();
                
                let targetCard = card;
                activeBoard.lists.forEach(l => {
                    const found = l.cards.find(c => String(c.id) === String(card.id));
                    if (found) targetCard = found;
                });
                
                if (newTitle && newTitle !== targetCard.title) {
                    const oldTitle = targetCard.title;
                    targetCard.title = newTitle;
                    saveState();
                    render();
                    
                    if (targetCard.isPipedrive) {
                        const pId = String(targetCard.id).replace('pd_', '');
                        try {
                            const res = await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/deals/${pId}?api_token=${pipedriveToken}`, {
                                method: 'PUT',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ title: newTitle })
                            });
                            if (!res.ok) throw new Error("Failed");
                            if (targetCard.pipedriveData) targetCard.pipedriveData.title = newTitle;
                            syncPipedrive();
                            const modalInput = document.getElementById('pipedriveActionDealTitleInput');
                            if (modalInput && typeof activePipedriveDealId !== 'undefined' && activePipedriveDealId === pId) {
                                modalInput.value = newTitle;
                            }
                        } catch (e) {
                            showToast("Failed to rename Pipedrive deal");
                            targetCard.title = oldTitle;
                            saveState();
                            render();
                        }
                    } else if (targetCard.isTrello || targetCard.isTrelloTask || targetCard.isTrelloTask2) {
                        try {
                            const trKey = localStorage.getItem('trelloKey');
                            const trToken = localStorage.getItem('trelloToken');
                            const res = await fetch(`https://api.trello.com/1/cards/${targetCard.id}?key=${trKey}&token=${trToken}`, {
                                method: 'PUT',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ name: newTitle })
                            });
                            if (!res.ok) throw new Error("Failed connecting to Trello API");
                            // sync should happen naturally in background, no need to trigger explicit sync
                        } catch (e) {
                            showToast("Failed to rename Trello task");
                            targetCard.title = oldTitle;
                            saveState();
                            render();
                        }
                    }
                } else {
                    titleTextWrap.textContent = targetCard.title;
                }
            };
            titleTextWrap.onkeydown = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    titleTextWrap.blur();
                }
            };
            
            leftCol.appendChild(titleTextWrap);
            
            let subtitleTextWrap = null;
            if (list.trackerType === 'ads' || card.isPipedrive || list.pipedriveStageId) {
                if (!activeBoard.cardSubtitles) activeBoard.cardSubtitles = {};
                subtitleTextWrap = document.createElement('span');
            subtitleTextWrap.innerText = activeBoard.cardSubtitles[card.id] || 'Add subtitle...';
            if (!activeBoard.cardSubtitles[card.id]) {
                subtitleTextWrap.style.display = 'none';
            }
            
            subtitleTextWrap.style.lineHeight = "1.4";
            subtitleTextWrap.style.whiteSpace = "pre-wrap";
            subtitleTextWrap.style.wordBreak = "break-word";
            subtitleTextWrap.style.cursor = 'text';
            subtitleTextWrap.style.padding = '2px';
            subtitleTextWrap.style.margin = '2px -2px -2px -2px';
            subtitleTextWrap.style.borderRadius = '4px';
            subtitleTextWrap.style.transition = 'background 0.2s';
            subtitleTextWrap.style.outline = 'none';
            subtitleTextWrap.style.fontSize = '12px';
            subtitleTextWrap.style.color = '#5e6c84';
            subtitleTextWrap.dir = 'auto';
            
            subtitleTextWrap.contentEditable = 'false';
            if(subtitleTextWrap) subtitleTextWrap.onclick = (e) => {
                e.stopPropagation();
                if (subtitleTextWrap.contentEditable !== 'true') {
                    subtitleTextWrap.contentEditable = 'true';
                    setTimeout(() => {
                        subtitleTextWrap.focus();
                        if (subtitleTextWrap.textContent === 'Add subtitle...') {
                            subtitleTextWrap.textContent = '';
                        }
                    }, 10);
                }
            };
            subtitleTextWrap.onfocus = () => {
                subtitleTextWrap.style.background = 'rgba(9, 30, 66, 0.08)';
                subtitleTextWrap.style.cursor = 'text';
            };
            subtitleTextWrap.onblur = async () => {
                subtitleTextWrap.contentEditable = 'false';
                subtitleTextWrap.style.background = '';
                subtitleTextWrap.style.cursor = 'pointer';
                const newSubtitle = subtitleTextWrap.innerText.trim();
                
                if (newSubtitle && newSubtitle !== 'Add subtitle...') {
                    if (newSubtitle !== activeBoard.cardSubtitles[card.id]) {
                        activeBoard.cardSubtitles[card.id] = newSubtitle;
                        saveState();
                        render();
                    }
                } else {
                    if (activeBoard.cardSubtitles[card.id]) {
                        activeBoard.cardSubtitles[card.id] = '';
                        saveState();
                    }
                    subtitleTextWrap.textContent = 'Add subtitle...';
                    subtitleTextWrap.style.display = 'none';
                    if (subtitleTextWrap._footerBtn) {
                        subtitleTextWrap._footerBtn.style.display = 'flex';
                    }
                }
            };
                subtitleTextWrap.onkeydown = (e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        subtitleTextWrap.blur();
                    }
                };
                
                leftCol.appendChild(subtitleTextWrap);
            }
            
            if (card.isTrelloDeleted && card.isTrelloTask) {
                const deletedBadge = document.createElement('div');
                deletedBadge.textContent = "Done";
                deletedBadge.style.backgroundColor = '#ffebe6';
                deletedBadge.style.color = '#bf2600';
                deletedBadge.style.fontSize = '11px';
                deletedBadge.style.fontWeight = '700';
                deletedBadge.style.padding = '3px 6px';
                deletedBadge.style.borderRadius = '3px';
                deletedBadge.style.alignSelf = 'flex-start';
                deletedBadge.style.marginTop = '4px';
                deletedBadge.style.lineHeight = '1';
                leftCol.appendChild(deletedBadge);
                cardEl.style.opacity = '0.6';
            }
            
            if (card.isPipedrive && activeBoard.pipedriveNoteFieldKey && card.pipedriveData) {
                const noteVal = card.pipedriveData[activeBoard.pipedriveNoteFieldKey] || '';
                if (noteVal.trim() !== '') {
                    const noteDisplay = document.createElement('div');
                    noteDisplay.style.fontSize = '12px';
                    noteDisplay.style.color = '#5e6c84';
                    noteDisplay.style.marginTop = '4px';
                    noteDisplay.style.marginBottom = '6px';
                    noteDisplay.style.lineHeight = '1.4';
                    noteDisplay.style.wordBreak = 'break-word';
                    noteDisplay.style.whiteSpace = 'pre-wrap';
                    noteDisplay.textContent = noteVal;
                    leftCol.appendChild(noteDisplay);
                }
            }
            
            let globalValWrap = null;
            
            if (card.isPipedrive || list.isMoneySmelling || list.isNewClients) {
                let isFirstPdStage = list.showQualification;
                if (isFirstPdStage === undefined) {
                    isFirstPdStage = (String(list.pipedriveStageId) === String(activeBoard.pipedriveFirstStageId));
                }

                if (card.isPipedrive && activeBoard.pipedriveQualificationFieldKey && 
                    isFirstPdStage && 
                    card.pipedriveData && 
                    card.pipedriveData[activeBoard.pipedriveQualificationFieldKey]) {
                        
                    const qualVal = card.pipedriveData[activeBoard.pipedriveQualificationFieldKey];
                    const qualWrap = document.createElement('div');
                    qualWrap.textContent = qualVal;
                    qualWrap.style.fontSize = "11px";
                    qualWrap.style.fontWeight = "600";
                    qualWrap.style.color = "#7A869A";
                    qualWrap.style.fontStyle = "italic";
                    qualWrap.style.marginBottom = "4px";
                    
                    leftCol.appendChild(qualWrap);
                }
                
                const metaRow = document.createElement('div');
                metaRow.style.display = 'flex';
                metaRow.style.alignItems = 'center';
                metaRow.style.gap = '8px';
                metaRow.style.flexWrap = 'nowrap';
                metaRow.style.width = '100%';
                let displayValStr = null;
                if (card.isPipedrive && card.pipedriveData && card.pipedriveData.formatted_value) {
                    displayValStr = card.pipedriveData.formatted_value;
                } else if (!card.isPipedrive && card.dealValue) {
                    displayValStr = `SAR ${card.dealValue.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
                } else if (!card.isPipedrive && !card.dealValue && (list.isMoneySmelling || list.isNewClients)) {
                    displayValStr = "Add Value";
                }

                if (displayValStr || card.dain) {
                    const valsContainer = document.createElement('div');
                    valsContainer.style.display = 'flex';
                    valsContainer.style.alignItems = 'center';
                    valsContainer.style.gap = '6px';
                    valsContainer.style.flexWrap = 'wrap';
                    
                    if (displayValStr) {
                        globalValWrap = document.createElement('span');
                        let displayVal = displayValStr;
                        if (displayVal.includes('SAR')) {
                            const sarSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1124.14 1256.39" style="width: 1.2em; height: 1.2em; margin-right: 4px; display: inline-block; flex-shrink: 0;"><path fill="currentColor" d="M699.62,1113.02h0c-20.06,44.48-33.32,92.75-38.4,143.37l424.51-90.24c20.06-44.47,33.31-92.75,38.4-143.37l-424.51,90.24Z"></path><path fill="currentColor" d="M1085.73,895.8c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.33v-135.2l292.27-62.11c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.27V66.13c-50.67,28.45-95.67,66.32-132.25,110.99v403.35l-132.25,28.11V0c-50.67,28.44-95.67,66.32-132.25,110.99v525.69l-295.91,62.88c-20.06,44.47-33.33,92.75-38.42,143.37l334.33-71.05v170.26l-358.3,76.14c-20.06,44.47-33.32,92.75-38.4,143.37l375.04-79.7c30.53-6.35,56.77-24.4,73.83-49.24l68.78-101.97v-.02c7.14-10.55,11.3-23.27,11.3-36.97v-149.98l132.25-28.11v270.4l424.53-90.28Z"></path></svg>`;
                            displayVal = displayVal.replace('SAR', sarSvg).trim();
                        }
                        globalValWrap.innerHTML = displayVal;
                        globalValWrap.style.fontSize = "16px";
                        globalValWrap.style.fontWeight = "800";
                        if (displayVal === "Add Value") {
                            globalValWrap.style.color = "#7A869A";
                            globalValWrap.style.fontSize = "12px";
                            globalValWrap.style.borderBottom = "1px dashed #7A869A";
                            globalValWrap.style.cursor = "pointer";
                            globalValWrap.style.fontWeight = "600";
                        } else if (list.isMoneySmelling) {
                            globalValWrap.style.color = "#DC2626"; 
                            globalValWrap.style.textShadow = "0px 1px 2px rgba(220, 38, 38, 0.2)";
                        } else {
                            globalValWrap.style.color = "#00875A"; 
                        }
                        globalValWrap.style.letterSpacing = "0.3px";
                        globalValWrap.style.display = "flex";
                        globalValWrap.style.alignItems = "center";
                        valsContainer.appendChild(globalValWrap);
                    }
                    
                    if (card.dain) {
                        const dainWrap = document.createElement('span');
                        dainWrap.style.color = '#DC2626';
                        dainWrap.style.fontSize = '12px';
                        dainWrap.style.fontWeight = '700';
                        dainWrap.style.background = '#FEE2E2';
                        dainWrap.style.padding = '2px 6px';
                        dainWrap.style.borderRadius = '4px';
                        dainWrap.innerHTML = `دين: ${card.dain.toLocaleString()}`;
                        valsContainer.appendChild(dainWrap);
                    }
                    
                    if (!card.isPipedrive && (list.isMoneySmelling || list.isNewClients)) {
                        valsContainer.style.cursor = "pointer";
                        valsContainer.title = "Click to edit financials";
                        valsContainer.onclick = (e) => {
                            e.stopPropagation();
                            const popupWrap = document.createElement('div');
                            popupWrap.style.cssText = 'position:fixed; top:0; left:0; width:100vw; height:100vh; background:rgba(0,0,0,0.5); z-index:999999; display:flex; align-items:center; justify-content:center; backdrop-filter:blur(4px);';
                            
                            const popupBox = document.createElement('div');
                            popupBox.style.cssText = 'background:#fff; border-radius:12px; padding:24px; box-shadow:0 10px 40px rgba(0,0,0,0.25); width:360px; transform:translateY(20px); opacity:0; transition:all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275); display:flex; flex-direction:column; gap:16px;';
                            
                            popupBox.innerHTML = `
                                <h3 style="margin:0; font-size:18px; color:#172b4d;">Edit Deal Financials</h3>
                                
                                <div style="display:flex; flex-direction:column; gap:4px;">
                                    <label style="font-size:12px; font-weight:600; color:#5e6c84;">Deal Value (SAR)</label>
                                    <input type="number" id="modalDealVal" value="${card.dealValue || ''}" placeholder="e.g. 1000" style="padding:10px; border:1px solid #dfe1e6; border-radius:6px; font-size:14px; outline:none; transition:border 0.2s;">
                                </div>
                                
                                <div style="display:flex; flex-direction:column; gap:4px;">
                                    <label style="font-size:12px; font-weight:600; color:#DC2626;">Dain / Debt (SAR)</label>
                                    <input type="number" id="modalDainVal" value="${card.dain || ''}" placeholder="e.g. 500" style="padding:10px; border:1px solid #ffcccc; background:#fff5f5; border-radius:6px; font-size:14px; outline:none; transition:border 0.2s;">
                                </div>
                                
                                <div style="display:flex; gap:8px; justify-content:flex-end; margin-top:8px;">
                                    <button id="modalCancelBtn" style="padding:8px 16px; font-size:14px; background:#f4f5f7; color:#172b4d; border:none; border-radius:6px; cursor:pointer; font-weight:600; transition:background 0.2s;">Cancel</button>
                                    <button id="modalSaveBtn" style="padding:8px 16px; font-size:14px; background:#0052cc; color:#fff; border:none; border-radius:6px; cursor:pointer; font-weight:600; transition:background 0.2s;">Save</button>
                                </div>
                            `;
                            
                            popupWrap.appendChild(popupBox);
                            document.body.appendChild(popupWrap);
                            
                            requestAnimationFrame(() => {
                                popupBox.style.transform = 'translateY(0)';
                                popupBox.style.opacity = '1';
                            });
                            
                            const closePopup = () => {
                                popupBox.style.transform = 'translateY(20px)';
                                popupBox.style.opacity = '0';
                                setTimeout(() => popupWrap.remove(), 300);
                            };
                            
                            popupBox.querySelector('#modalCancelBtn').onclick = closePopup;
                            popupWrap.onclick = (e) => { if(e.target === popupWrap) closePopup(); };
                            
                            const saveBtn = popupBox.querySelector('#modalSaveBtn');
                            const dealInput = popupBox.querySelector('#modalDealVal');
                            const dainInput = popupBox.querySelector('#modalDainVal');
                            
                            dealInput.focus();
                            
                            saveBtn.onclick = () => {
                                const val = parseFloat(dealInput.value);
                                const dainVal = parseFloat(dainInput.value);
                                
                                let changed = false;
                                if (!isNaN(val)) {
                                    if (card.dealValue !== val) { card.dealValue = val; changed = true; }
                                } else if (dealInput.value.trim() === "") {
                                    if (card.dealValue !== undefined) { delete card.dealValue; changed = true; }
                                }
                                
                                if (!isNaN(dainVal)) {
                                    if (card.dain !== dainVal) { card.dain = dainVal; changed = true; }
                                } else if (dainInput.value.trim() === "") {
                                    if (card.dain !== undefined) { delete card.dain; changed = true; }
                                }
                                
                                if (changed) {
                                    saveState();
                                    render();
                                }
                                closePopup();
                            };
                            
                            const handleEnter = (e) => { if(e.key === 'Enter') saveBtn.click(); };
                            dealInput.onkeydown = handleEnter;
                            dainInput.onkeydown = handleEnter;
                        };
                    }
                    
                    leftCol.appendChild(valsContainer);
                }
                
                const spacer = document.createElement('span');
                spacer.style.flex = "1";
                metaRow.appendChild(spacer);
                
                leftCol.appendChild(metaRow);
            }
            
            titleEl.style.display = 'flex';
            titleEl.style.justifyContent = 'space-between';
            titleEl.style.alignItems = 'flex-start';
            titleEl.appendChild(leftCol);
            
            if (activeBoard.showCardsCheck && activeBoard.showCardsCheck[list.id]) {
                const cardCheckWrap = document.createElement('div');
                cardCheckWrap.style.display = 'flex';
                cardCheckWrap.style.alignItems = 'flex-start';
                cardCheckWrap.style.justifyContent = 'center';
                cardCheckWrap.style.marginLeft = '8px';
                cardCheckWrap.style.marginTop = '2px';
                cardCheckWrap.style.flexShrink = '0';
                cardCheckWrap.style.cursor = 'pointer';
                
                const isChecked = activeBoard.cardChecks && 
                                  typeof activeBoard.cardChecks[card.id] === 'number' && 
                                  (Date.now() - activeBoard.cardChecks[card.id] < 24 * 60 * 60 * 1000);
                                  
                const checkedSvg = `
                    <svg width="20" height="20" viewBox="0 0 24 24">
                        <circle cx="12" cy="12" r="10" fill="#20c997" stroke="none"/>
                        <path d="M7.5 12 L10.5 15 L16.5 9" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>`;
                    
                const uncheckedSvg = `
                    <svg width="20" height="20" viewBox="0 0 24 24">
                        <circle cx="12" cy="12" r="9" fill="none" stroke="#dfe1e6" stroke-width="2"/>
                    </svg>`;

                cardCheckWrap.innerHTML = isChecked ? checkedSvg : uncheckedSvg;
                
                cardCheckWrap.onclick = (e) => {
                    e.stopPropagation();
                    if (!activeBoard.cardChecks) activeBoard.cardChecks = {};
                    if (isChecked) {
                        delete activeBoard.cardChecks[card.id];
                    } else {
                        activeBoard.cardChecks[card.id] = Date.now();
                    }
                    saveState();
                    render();
                };
                
                titleEl.appendChild(cardCheckWrap);
            }
            
            if (list.trackerType === 'ads') {
                const hasIssue = activeBoard.adCardIssues && activeBoard.adCardIssues[card.id];
                const isWhatsappActive = activeBoard.adCardWhatsapp && activeBoard.adCardWhatsapp[card.id];
                const hasTax = activeBoard.adCardTax && activeBoard.adCardTax[card.id];
                const needsLaunch = activeBoard.adCardLaunch && activeBoard.adCardLaunch[card.id];
                const needsInquiry = activeBoard.adCardInquire && activeBoard.adCardInquire[card.id];
                
                if (hasIssue) {
                    const ccWrap = document.createElement('div');
                    ccWrap.style.display = 'flex';
                    ccWrap.style.alignItems = 'flex-start';
                    ccWrap.style.justifyContent = 'center';
                    ccWrap.style.marginLeft = '6px';
                    ccWrap.style.marginTop = '2px';
                    ccWrap.style.flexShrink = '0';
                    ccWrap.style.cursor = 'pointer';
                    
                    const redCcSvg = `
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="#fff5f5" stroke="#e53935" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <rect x="2" y="5" width="20" height="14" rx="2" ry="2"></rect>
                            <line x1="2" y1="10" x2="22" y2="10"></line>
                        </svg>`;

                    ccWrap.innerHTML = redCcSvg;
                    ccWrap.title = 'مشكلة في البطاقة';
                    
                    ccWrap.onclick = (e) => {
                        e.stopPropagation();
                        window.showAdsCardOptions(card, activeBoard, () => {
                            saveState();
                            render();
                        });
                    };
                    
                    titleEl.appendChild(ccWrap);
                }

                if (isWhatsappActive) {
                    const waWrap = document.createElement('div');
                    waWrap.style.display = 'flex';
                    waWrap.style.alignItems = 'flex-start';
                    waWrap.style.justifyContent = 'center';
                    waWrap.style.marginLeft = '6px';
                    waWrap.style.marginTop = '2px';
                    waWrap.style.flexShrink = '0';
                    waWrap.style.cursor = 'pointer';
                    
                    const greenWaSvg = `
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#16a34a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path>
                        </svg>`;

                    waWrap.innerHTML = greenWaSvg;
                    waWrap.title = 'أتمتة الواتساب مفعلة';
                    
                    waWrap.onclick = (e) => {
                        e.stopPropagation();
                        window.showAdsCardOptions(card, activeBoard, () => {
                            saveState();
                            render();
                        });
                    };
                    
                    titleEl.appendChild(waWrap);
                }

                if (hasTax) {
                    const taxWrap = document.createElement('div');
                    taxWrap.style.display = 'flex';
                    taxWrap.style.alignItems = 'flex-start';
                    taxWrap.style.justifyContent = 'center';
                    taxWrap.style.marginLeft = '6px';
                    taxWrap.style.marginTop = '2px';
                    taxWrap.style.flexShrink = '0';
                    taxWrap.style.cursor = 'pointer';
                    
                    const scaryTaxSvg = `
                        <svg width="22" height="22" viewBox="0 0 24 24" style="filter: drop-shadow(0 2px 4px rgba(220, 38, 38, 0.6));">
                            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" fill="#ef4444" stroke="#991b1b" stroke-width="2" stroke-linejoin="round"/>
                            <line x1="12" y1="9" x2="12" y2="14" stroke="#ffffff" stroke-width="3" stroke-linecap="round"/>
                            <circle cx="12" cy="17.5" r="1.5" fill="#ffffff"/>
                        </svg>`;

                    taxWrap.innerHTML = scaryTaxSvg;
                    taxWrap.title = 'ضريبة مضافة';
                    
                    taxWrap.onclick = (e) => {
                        e.stopPropagation();
                        window.showAdsCardOptions(card, activeBoard, () => {
                            saveState();
                            render();
                        });
                    };
                    
                    titleEl.appendChild(taxWrap);
                }

                if (needsLaunch) {
                    const launchWrap = document.createElement('div');
                    launchWrap.style.display = 'flex';
                    launchWrap.style.alignItems = 'flex-start';
                    launchWrap.style.justifyContent = 'center';
                    launchWrap.style.marginLeft = '6px';
                    launchWrap.style.marginTop = '2px';
                    launchWrap.style.flexShrink = '0';
                    launchWrap.style.cursor = 'pointer';
                    
                    const blueLaunchSvg = `
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="m3 11 18-5v12L3 14v-3z"></path>
                            <path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"></path>
                        </svg>`;

                    launchWrap.innerHTML = blueLaunchSvg;
                    launchWrap.title = 'يتطلب إطلاق الإعلان';
                    
                    launchWrap.onclick = (e) => {
                        e.stopPropagation();
                        window.showAdsCardOptions(card, activeBoard, () => {
                            saveState();
                            render();
                        });
                    };
                    
                    titleEl.appendChild(launchWrap);
                }

                if (needsInquiry) {
                    const inquireWrap = document.createElement('div');
                    inquireWrap.style.display = 'flex';
                    inquireWrap.style.alignItems = 'flex-start';
                    inquireWrap.style.justifyContent = 'center';
                    inquireWrap.style.marginLeft = '6px';
                    inquireWrap.style.marginTop = '2px';
                    inquireWrap.style.flexShrink = '0';
                    inquireWrap.style.cursor = 'pointer';
                    
                    const purpleInquireSvg = `
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#a855f7" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
                            <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path>
                            <line x1="12" y1="17" x2="12.01" y2="17"></line>
                        </svg>`;

                    inquireWrap.innerHTML = purpleInquireSvg;
                    inquireWrap.title = 'استفسار عن الأداء';
                    
                    inquireWrap.onclick = (e) => {
                        e.stopPropagation();
                        window.showAdsCardOptions(card, activeBoard, () => {
                            saveState();
                            render();
                        });
                    };
                    
                    titleEl.appendChild(inquireWrap);
                }

                const subDateStr = activeBoard.adCardSubscription && activeBoard.adCardSubscription[card.id];
                if (subDateStr) {
                    const startDate = new Date(subDateStr);
                    const now = new Date();
                    // normalize dates to start of day for accurate day calculation
                    const startDay = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
                    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
                    
                    const msPassed = today.getTime() - startDay.getTime();
                    const daysPassed = Math.floor(msPassed / (1000 * 60 * 60 * 24));
                    const daysLeft = 30 - daysPassed;
                    
                    const getDaysText = (d) => {
                        const absD = Math.abs(d);
                        if (absD >= 3 && absD <= 10) return 'أيام';
                        return 'يوم';
                    };
                    const daysWord = getDaysText(daysLeft);

                    let badgeColor = '#1f822b'; // Soft Green
                    let badgeBg = '#eaf2e3';
                    let badgeText = `${daysLeft}`;
                    
                    if (daysLeft < 0) {
                        badgeColor = '#ef4444'; // Red
                        badgeBg = '#fee2e2';
                        badgeText = `⚠️ متأخر ${Math.abs(daysLeft)} ${daysWord}`;
                    } else if (daysLeft <= 5 && daysLeft > 0) {
                        badgeColor = '#f97316'; // Orange
                        badgeBg = '#ffedd5';
                        badgeText = `🚨 باقي ${daysLeft} ${daysWord}`;
                    } else if (daysLeft === 0) {
                        badgeColor = '#ef4444'; // Red
                        badgeBg = '#fee2e2';
                        badgeText = `⚠️ ينتهي اليوم`;
                    }

                    subWrap = document.createElement('div');
                    subWrap.style.display = 'inline-flex';
                    subWrap.style.alignItems = 'center';
                    subWrap.style.justifyContent = 'center';
                    subWrap.style.padding = '2px 6px';
                    subWrap.style.borderRadius = '6px';
                    subWrap.style.fontSize = '10px';
                    subWrap.style.fontWeight = '600';
                    subWrap.style.color = badgeColor;
                    subWrap.style.background = badgeBg;
                    subWrap.style.cursor = 'pointer';
                    subWrap.style.border = `1px solid ${badgeColor}40`;
                    subWrap.title = `تاريخ البداية: ${subDateStr}`;
                    subWrap.innerText = badgeText;
                    
                    subWrap.onclick = (e) => {
                        e.stopPropagation();
                        window.showAdsCardOptions(card, activeBoard, () => {
                            saveState();
                            render();
                        });
                    };
                }
            }
            
            let waVal = null;
            if (card.whatsappPhone) {
                waVal = card.whatsappPhone;
            } else if (card.isPipedrive && activeBoard.pipedriveWhatsappFieldKey && card.pipedriveData) {
                waVal = card.pipedriveData[activeBoard.pipedriveWhatsappFieldKey];
            }
            if (waVal) {
                const waNum = String(waVal).replace(/[^\d+]/g, '');
                if (waNum.length > 5) {
                        const waLink = document.createElement('a');
                        // Use native app URI scheme to skip the browser prompt
                        waLink.href = `whatsapp://send?phone=${waNum.startsWith('+') ? waNum.substring(1) : waNum}`;
                        waLink.target = '_blank';
                        if(waLink) waLink.onclick = (e) => e.stopPropagation();
                        waLink.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="#25D366"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.878-.788-1.47-1.761-1.643-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51a12.8 12.8 0 0 0-.57-.01c-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>`;
                        
                        waLink.style.display = 'flex';
                        waLink.style.alignItems = 'center';
                        waLink.style.justifyContent = 'center';
                        waLink.style.padding = '4px';
                        waLink.style.borderRadius = '50%';
                        waLink.style.background = 'rgba(37, 211, 102, 0.1)';
                        waLink.style.transition = 'all 0.2s ease';
                        
                        waLink.onmouseenter = () => { waLink.style.background = 'rgba(37, 211, 102, 0.2)'; waLink.style.transform = 'scale(1.1)'; };
                        waLink.onmouseleave = () => { waLink.style.background = 'rgba(37, 211, 102, 0.1)'; waLink.style.transform = 'scale(1)'; };
                        
                        titleEl.appendChild(waLink);
                    }
                }
            
            const pinBtn = document.createElement('div');
            pinBtn.className = 'card-pin-btn';
            pinBtn.style.position = 'absolute';
            pinBtn.style.right = '-8px';
            pinBtn.style.top = '-8px';
            pinBtn.style.width = '24px';
            pinBtn.style.height = '24px';
            pinBtn.style.cursor = 'pointer';
            pinBtn.style.opacity = card.isPinned ? '1' : '0';
            pinBtn.style.transition = 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)';
            pinBtn.style.background = card.isPinned ? '#172b4d' : '#fff';
            pinBtn.style.borderRadius = '50%';
            pinBtn.style.boxShadow = '0 2px 6px rgba(0,0,0,0.15)';
            pinBtn.style.zIndex = '10';
            pinBtn.style.display = 'flex';
            pinBtn.style.alignItems = 'center';
            pinBtn.style.justifyContent = 'center';
            pinBtn.title = card.isPinned ? "Unpin card" : "Pin card to top";
            
            const pinSvg = `<svg width="12" height="12" viewBox="0 0 24 24" fill="${card.isPinned ? '#ffffff' : 'none'}" stroke="${card.isPinned ? '#ffffff' : '#172b4d'}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="17" x2="12" y2="22"></line><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.68V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3v4.68a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"></path></svg>`;
            pinBtn.innerHTML = pinSvg;
            
            pinBtn.onmousedown = (e) => {
                e.preventDefault();
                e.stopPropagation();
            };
            
            if(pinBtn) pinBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                card.isPinned = !card.isPinned;
                saveState();
                render();
            };
            
            if (card.isPinned) pinBtn.classList.add('pinned');
            
            cardEl.style.position = 'relative';
            cardEl.style.overflow = 'visible';
            if (!list.pipedriveStageId) {
                cardEl.appendChild(pinBtn);
            }

            cardEl.appendChild(titleEl);

            if (list.isNewClients) {
                const checklist = ensureCardChecklist(card);
                if (checklist.length > 0) {
                    const checklistWrap = document.createElement('div');
                    checklistWrap.className = 'nc-checklist-wrap';

                    const doneCount = checklist.filter(i => i.checked).length;
                    const checklistHeader = document.createElement('div');
                    checklistHeader.style.display = 'flex';
                    checklistHeader.style.alignItems = 'center';
                    checklistHeader.style.justifyContent = 'space-between';
                    checklistHeader.style.cursor = 'pointer';
                    checklistHeader.style.marginBottom = card.isChecklistCollapsed ? '0px' : '6px';
                    checklistHeader.style.paddingTop = '4px';
                    checklistHeader.style.color = '#5e6c84';
                    checklistHeader.style.fontSize = '12px';
                    checklistHeader.style.fontWeight = '600';
                    
                    const titleWrap = document.createElement('div');
                    titleWrap.style.display = 'flex';
                    titleWrap.style.alignItems = 'center';
                    titleWrap.style.gap = '6px';
                    titleWrap.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 11 12 14 22 4"></polyline><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg>
                                           <span>Checklist</span> <span style="opacity:0.7; font-weight:500;">(${doneCount}/${checklist.length})</span>`;

                    const toggleIcon = document.createElement('div');
                    toggleIcon.style.display = 'flex';
                    toggleIcon.innerHTML = card.isChecklistCollapsed ? 
                        `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>` : 
                        `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"></polyline></svg>`;

                    checklistHeader.appendChild(titleWrap);
                    checklistHeader.appendChild(toggleIcon);

                    checklistHeader.onclick = (e) => {
                        e.stopPropagation();
                        card.isChecklistCollapsed = !card.isChecklistCollapsed;
                        saveState();
                        render();
                    };

                    checklistWrap.appendChild(checklistHeader);

                    if (!card.isChecklistCollapsed) {
                        const itemsWrap = document.createElement('div');
                        itemsWrap.className = 'nc-checklist-items-wrap';

                        checklist.forEach((item, index) => {
                            const itemContainer = document.createElement('div');
                            itemContainer.style.display = 'flex';
                            itemContainer.style.flexDirection = 'column';
                            itemContainer.style.marginBottom = '2px';
                            itemContainer.dataset.index = index;

                            const row = document.createElement('div');
                            row.className = 'nc-card-row';
                            row.onmousedown = (e) => e.stopPropagation();
                            if(row) row.onclick = (e) => e.stopPropagation();

                            const dragHandle = document.createElement('div');
                            dragHandle.className = 'nc-drag-handle';
                            dragHandle.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#cbd5e1" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="19" r="1"/></svg>';
                            dragHandle.style.cursor = 'grab';
                            dragHandle.style.padding = '0 2px';
                            dragHandle.style.display = 'flex';
                            dragHandle.style.marginRight = '2px';
                            dragHandle.title = "Drag to reorder";
                            
                            const checkbox = document.createElement('input');
                            checkbox.type = 'checkbox';
                            checkbox.checked = !!item.checked;
                            checkbox.onchange = (e) => {
                                const isChecked = e.target.checked;
                                text.classList.toggle('nc-done', isChecked);
                                setTimeout(() => {
                                    const liveChecklist = ensureCardChecklist(card);
                                    liveChecklist[index].checked = isChecked;
                                    saveState();
                                    render();
                                }, 0);
                            };

                            const text = document.createElement('input');
                            text.type = 'text';
                            text.value = item.text;
                            text.className = 'nc-card-text' + (item.checked ? ' nc-done' : '');
                            text.spellcheck = false;
                            text.style.flex = '1';
                            if(text) text.onclick = (e) => e.stopPropagation();
                            text.oninput = (e) => {
                                const liveChecklist = ensureCardChecklist(card);
                                liveChecklist[index].text = e.target.value;
                            };
                            text.onblur = (e) => {
                                const val = e.target.value.trim();
                                const liveChecklist = ensureCardChecklist(card);
                                if (!val && !liveChecklist[index].comment) {
                                    liveChecklist.splice(index, 1);
                                    saveState();
                                    setTimeout(() => render(), 0);
                                } else {
                                    if (liveChecklist[index] && liveChecklist[index].text !== val) {
                                        liveChecklist[index].text = val;
                                        saveState();
                                    }
                                }
                            };
                            text.onkeydown = (e) => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    text.blur();
                                }
                            };

                            const commentBtn = document.createElement('div');
                            commentBtn.innerHTML = `<svg style="pointer-events: none;" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="${item.comment ? '#0c66e4' : '#94a3b8'}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>`;
                            commentBtn.style.cursor = 'pointer';
                            commentBtn.style.display = 'flex';
                            commentBtn.style.padding = '0 4px';
                            commentBtn.title = "Add a comment";
                            commentBtn.onclick = (e) => {
                                e.stopPropagation();
                                if (document.activeElement) document.activeElement.blur();
                                const liveChecklist = ensureCardChecklist(card);
                                liveChecklist[index].showComment = !liveChecklist[index].showComment;
                                saveState();
                                setTimeout(() => render(), 0);
                            };

                            row.appendChild(dragHandle);
                            row.appendChild(checkbox);
                            row.appendChild(text);
                            row.appendChild(commentBtn);
                            itemContainer.appendChild(row);

                            if (item.showComment) {
                                const commentWrap = document.createElement('div');
                                commentWrap.style.paddingLeft = '36px'; // adjusted for drag handle
                                commentWrap.style.paddingRight = '20px';
                                commentWrap.style.marginTop = '-2px';
                                commentWrap.style.marginBottom = '6px';
                                
                                const commentInput = document.createElement('textarea');
                                commentInput.value = item.comment || '';
                                commentInput.placeholder = 'Add details or a comment...';
                                commentInput.style.width = '100%';
                                commentInput.style.fontSize = '12px';
                                commentInput.style.color = '#475569';
                                commentInput.style.padding = '4px 8px';
                                commentInput.style.border = '1px solid #e2e8f0';
                                commentInput.style.borderRadius = '4px';
                                commentInput.style.resize = 'vertical';
                                commentInput.style.minHeight = '32px';
                                commentInput.style.backgroundColor = '#f8fafc';
                                commentInput.style.outline = 'none';
                                commentInput.style.fontFamily = 'inherit';
                                commentInput.onmousedown = (e) => e.stopPropagation();
                                commentInput.onclick = (e) => e.stopPropagation();
                                
                                commentInput.oninput = (e) => {
                                    const liveChecklist = ensureCardChecklist(card);
                                    liveChecklist[index].comment = e.target.value;
                                };
                                commentInput.onblur = () => {
                                    saveState();
                                };
                                
                                commentWrap.appendChild(commentInput);
                                itemContainer.appendChild(commentWrap);
                                
                                if (!item.comment) {
                                    setTimeout(() => commentInput.focus(), 0);
                                }
                            }

                            itemsWrap.appendChild(itemContainer);
                        });

                        checklistWrap.appendChild(itemsWrap);
                        
                        // Try to initialize Sortable on the checklist items
                        if (typeof Sortable !== 'undefined') {
                            new Sortable(itemsWrap, {
                                animation: 150,
                                handle: '.nc-drag-handle',
                                onEnd: function (evt) {
                                    const oldIndex = evt.oldIndex;
                                    const newIndex = evt.newIndex;
                                    if (oldIndex !== newIndex && oldIndex !== undefined && newIndex !== undefined) {
                                        const liveChecklist = ensureCardChecklist(card);
                                        const [movedItem] = liveChecklist.splice(oldIndex, 1);
                                        liveChecklist.splice(newIndex, 0, movedItem);
                                        saveState();
                                        render();
                                    }
                                }
                            });
                        }

                        const addBtnWrap = document.createElement('div');
                        addBtnWrap.style.display = 'flex';
                        addBtnWrap.style.alignItems = 'center';
                        addBtnWrap.style.paddingLeft = '4px';
                        addBtnWrap.style.marginTop = '4px';
                        
                        const addIcon = document.createElement('div');
                        addIcon.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`;
                        addIcon.style.cursor = 'pointer';
                        addIcon.style.display = 'flex';
                        addIcon.style.transition = 'stroke 0.2s';
                        addIcon.onmouseover = () => addIcon.querySelector('svg').style.stroke = '#22a06b';
                        addIcon.onmouseout = () => addIcon.querySelector('svg').style.stroke = '#94a3b8';
                        addIcon.onmousedown = (e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            const liveChecklist = ensureCardChecklist(card);
                            liveChecklist.push({ text: 'New task...', checked: false });
                            saveState();
                            render();
                        };

                        addBtnWrap.appendChild(addIcon);
                        checklistWrap.appendChild(addBtnWrap);
                    }

                    cardEl.appendChild(checklistWrap);
                }
            }
            
            if (list.trackerType === 'ads') {
                const hud = document.createElement('div');
                hud.style.marginTop = '10px';
                hud.style.marginBottom = '2px';
                hud.style.display = 'flex';
                hud.style.justifyContent = 'flex-end';
                hud.style.gap = '6px';
                hud.style.flexWrap = 'wrap';
                
                const m = card.adsMetrics || {};
                
                // 'spendDiv' relocated to metaRow
                
                if (m.roas !== undefined && m.roas !== '' && !isNaN(m.roas)) {
                    hud.innerHTML += `<div style="background:#eaf2e3; color:#1f822b; padding:3px 8px; border-radius:6px; font-size:11px; font-weight:700; border:1px solid #b3dfb8;">🎯 ${m.roas}x</div>`;
                }
                if (m.cpa !== undefined && m.cpa !== '' && !isNaN(m.cpa)) {
                    hud.innerHTML += `<div style="background:#fff2f0; color:#ae2e24; padding:3px 8px; border-radius:6px; font-size:11px; font-weight:700; border:1px solid #ffbdad;">💸 CPA $${m.cpa}</div>`;
                }
                if (m.conversions !== undefined && m.conversions !== '' && !isNaN(m.conversions)) {
                    hud.innerHTML += `<div style="background:#f4f5f7; color:#5e6c84; padding:3px 8px; border-radius:6px; font-size:11px; font-weight:700; border:1px solid #dfe1e6;">👥 ${m.conversions}</div>`;
                }
                // 'platform' relocated to metaRow
                
                if (hud.innerHTML.trim() !== '') {
                    cardEl.appendChild(hud);
                }
            }
            
            let badgeWrap = null;
            let calculatorBadge = null;
            if (card.isTrello || card.isTrelloTask || list.isClientHappiness || list.isMoneySmelling || list.pipedriveStageId || list.trackerType === 'ads') {
                badgeWrap = document.createElement('div');
                badgeWrap.className = 'card-badges';
                badgeWrap.style.marginTop = '8px';
                badgeWrap.style.display = 'flex';
                badgeWrap.style.justifyContent = 'space-between';
                badgeWrap.style.alignItems = 'center';
                badgeWrap.style.flexWrap = 'nowrap';
                
                if (list.trackerType === 'ads') {
                    const m = card.adsMetrics || {};
                    let activePlatforms = Array.isArray(m.platforms) ? m.platforms : (m.platform ? [m.platform] : []);
                    const spendsObj = m.spends || {};
                    if (!m.spends && m.platform && m.spend !== undefined && m.spend !== null) {
                        spendsObj[m.platform] = m.spend;
                    }
                    
                    const isAnyActive = activePlatforms.length > 0;
                    
                    const activePlatWrap = document.createElement('div');
                    activePlatWrap.style.display = "flex";
                    activePlatWrap.style.flexWrap = "wrap";
                    activePlatWrap.style.rowGap = "8px";
                    activePlatWrap.style.columnGap = "8px";
                    if (isAnyActive) activePlatWrap.style.width = "100%";
                    
                    activePlatWrap.ondragover = (e) => {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                    };
                    activePlatWrap.ondrop = (e) => {
                        e.preventDefault();
                        try {
                            const pending = JSON.parse(e.dataTransfer.getData('application/json'));
                            if (pending.action === 'reorder' && pending.cardId === card.id) {
                                const liveCard = activeBoard.lists.flatMap(la => la.cards).find(ca => ca.id === card.id);
                                if (!liveCard || !liveCard.adsMetrics) return;
                                let mPlats = Array.isArray(liveCard.adsMetrics.platforms) ? [...liveCard.adsMetrics.platforms] : [];
                                const fromIdx = mPlats.indexOf(pending.sourceId);
                                if (fromIdx > -1) {
                                    mPlats.splice(fromIdx, 1);
                                    mPlats.push(pending.sourceId);
                                    liveCard.adsMetrics.platforms = mPlats;
                                    liveCard.adsMetrics.platform = mPlats.length > 0 ? mPlats[0] : null;
                                    const performUpdate = () => { if (document.activeElement) document.activeElement.blur(); saveState(); render(); };
                                    if (document.startViewTransition) document.startViewTransition(() => performUpdate());
                                    else performUpdate();
                                }
                            }
                        } catch(err) {}
                    };
                    
                    const inactivePlatWrap = document.createElement('div');
                    inactivePlatWrap.style.display = "flex";
                    inactivePlatWrap.style.alignItems = "center";
                    inactivePlatWrap.style.gap = "6px";
                    inactivePlatWrap.style.marginRight = "auto";

                    const addPlatformBtn = document.createElement('div');
                    addPlatformBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>';
                    addPlatformBtn.style.cursor = 'pointer';
                    addPlatformBtn.style.color = '#7A869A';
                    addPlatformBtn.style.background = '#f4f5f7';
                    addPlatformBtn.style.padding = '4px';
                    addPlatformBtn.style.borderRadius = '50%';
                    addPlatformBtn.style.display = 'flex';
                    addPlatformBtn.style.alignItems = 'center';
                    addPlatformBtn.style.justifyContent = 'center';
                    addPlatformBtn.title = 'Add Tracker';
                    addPlatformBtn.style.transition = 'all 0.2s ease';

                    const inactiveIconsDrawer = document.createElement('div');
                    inactiveIconsDrawer.style.display = 'flex';
                    inactiveIconsDrawer.style.alignItems = 'center';
                    inactiveIconsDrawer.style.gap = '6px';
                    inactiveIconsDrawer.style.overflow = 'hidden';
                    inactiveIconsDrawer.style.transition = 'all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275)';
                    
                    let drawerExpanded = m.drawerExpanded === true;
                    const updateDrawerUI = () => {
                        inactiveIconsDrawer.style.maxWidth = drawerExpanded ? '150px' : '0px';
                        inactiveIconsDrawer.style.opacity = drawerExpanded ? '1' : '0';
                        addPlatformBtn.style.transform = drawerExpanded ? 'rotate(45deg)' : 'rotate(0deg)';
                        addPlatformBtn.style.background = drawerExpanded ? '#e9f2ff' : '#f4f5f7';
                        addPlatformBtn.style.color = drawerExpanded ? '#0c66e4' : '#7A869A';
                    };
                    updateDrawerUI();

                    if(addPlatformBtn) addPlatformBtn.onclick = (e) => {
                        e.stopPropagation();
                        drawerExpanded = !drawerExpanded;
                        const liveCard = activeBoard.lists.flatMap(la => la.cards).find(ca => ca.id === card.id);
                        if (liveCard && liveCard.adsMetrics) liveCard.adsMetrics.drawerExpanded = drawerExpanded;
                        saveState();
                        updateDrawerUI();
                    };

                    inactivePlatWrap.appendChild(addPlatformBtn);
                    
                    const addSubtitleFooterBtn = document.createElement('div');
                    addSubtitleFooterBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>';
                    addSubtitleFooterBtn.style.cursor = 'pointer';
                    addSubtitleFooterBtn.style.color = '#7A869A';
                    addSubtitleFooterBtn.style.background = '#f4f5f7';
                    addSubtitleFooterBtn.style.padding = '4px';
                    addSubtitleFooterBtn.style.borderRadius = '50%';
                    addSubtitleFooterBtn.style.display = 'flex';
                    addSubtitleFooterBtn.style.alignItems = 'center';
                    addSubtitleFooterBtn.style.justifyContent = 'center';
                    addSubtitleFooterBtn.title = 'Add Subtitle';
                    addSubtitleFooterBtn.style.transition = 'all 0.2s ease';
                    
                    if (!activeBoard.cardSubtitles || !activeBoard.cardSubtitles[card.id]) {
                        addSubtitleFooterBtn.style.display = 'flex';
                    } else {
                        addSubtitleFooterBtn.style.display = 'none';
                    }

                    addSubtitleFooterBtn.onclick = (e) => {
                        e.stopPropagation();
                        if (subtitleTextWrap) {
                            subtitleTextWrap.style.display = 'block';
                            addSubtitleFooterBtn.style.display = 'none';
                            subtitleTextWrap.contentEditable = 'true';
                            setTimeout(() => subtitleTextWrap.focus(), 10);
                            if (subtitleTextWrap.textContent === 'Add subtitle...') {
                                subtitleTextWrap.textContent = '';
                            }
                        }
                    };

                    inactivePlatWrap.appendChild(addSubtitleFooterBtn);
                    
                    if (subtitleTextWrap) {
                        subtitleTextWrap._footerBtn = addSubtitleFooterBtn;
                    }

                    inactivePlatWrap.appendChild(inactiveIconsDrawer);
                    
                    const platforms = [
                        { id: 'Meta', color: '#1877F2', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" style="width: 1.1em; height: 1.1em; vertical-align: middle;"><path fill="currentColor" d="M504 256C504 119 393 8 256 8S8 119 8 256c0 123.78 90.69 226.38 209.25 245V327.69h-63V256h63v-54.64c0-62.15 37-96.48 93.67-96.48 27.14 0 55.52 4.84 55.52 4.84v61h-31.28c-30.8 0-40.41 19.12-40.41 38.73V256h68.78l-11 71.69h-57.78V501C413.31 482.38 504 379.78 504 256z"/></svg>' },
                        { id: 'IG', color: '#E1306C', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512" style="width: 1.1em; height: 1.1em; vertical-align: middle;"><path fill="currentColor" d="M224.1 141c-63.6 0-114.9 51.3-114.9 114.9s51.3 114.9 114.9 114.9S339 319.5 339 255.9 287.7 141 224.1 141zm0 189.6c-41.1 0-74.7-33.5-74.7-74.7s33.5-74.7 74.7-74.7 74.7 33.5 74.7 74.7-33.6 74.7-74.7 74.7zm146.4-194.3c0 14.9-12 26.8-26.8 26.8-14.9 0-26.8-12-26.8-26.8s12-26.8 26.8-26.8 26.8 12.2 26.8 26.8zm76.1 27.2c-1.7-35.9-9.9-67.7-36.2-93.9-26.2-26.2-58-34.4-93.9-36.2-37-2.1-147.9-2.1-184.9 0-35.8 1.7-67.6 9.9-93.9 36.1s-34.4 58-36.2 93.9c-2.1 37-2.1 147.9 0 184.9 1.7 35.9 9.9 67.7 36.2 93.9s58 34.4 93.9 36.2c37 2.1 147.9 2.1 184.9 0 35.9-1.7 67.7-9.9 93.9-36.2 26.2-26.2 34.4-58 36.2-93.9 2.1-37 2.1-147.8 0-184.8zM398.8 388c-7.8 19.6-22.9 34.7-42.6 42.6-29.5 11.7-99.5 9-132.1 9s-102.7 2.6-132.1-9c-19.6-7.8-34.7-22.9-42.6-42.6-11.7-29.5-9-99.5-9-132.1s-2.6-102.7 9-132.1c7.8-19.6 22.9-34.7 42.6-42.6 29.5-11.7 99.5-9 132.1-9s102.7-2.6 132.1 9c19.6 7.8 34.7 22.9 42.6 42.6 11.7 29.5 9 99.5 9 132.1s2.7 102.7-9 132.1z"/></svg>' },
                        { id: 'TikTok', color: '#000000', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 448 512" style="width: 1.1em; height: 1.1em; vertical-align: middle;"><path fill="currentColor" d="M448 209.91a210.06 210.06 0 0 1-122.77-39.25V349.38A162.55 162.55 0 1 1 185 188.31V278.2a74.62 74.62 0 1 0 52.23 71.18V0l88 0a121.18 121.18 0 0 0 1.86 22.17h0A122.18 122.18 0 0 0 381 102.39a121.43 121.43 0 0 0 67 20.14Z"/></svg>' },
                        { id: 'Google', color: '#4285F4', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 488 512" style="width: 1.1em; height: 1.1em; vertical-align: middle;"><path fill="currentColor" d="M488 261.8C488 403.3 391.1 504 248 504 110.8 504 0 393.2 0 256S110.8 8 248 8c66.8 0 123 24.5 166.3 64.9l-67.5 64.9C258.5 52.6 94.3 116.6 94.3 256c0 86.5 69.1 156.6 153.7 156.6 98.2 0 135-70.4 140.8-106.9H248v-85.3h236.1c2.3 12.7 3.9 24.9 3.9 41.4z"/></svg>' },
                        { id: 'Snapchat', color: '#FFFC00', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" style="width: 1.1em; height: 1.1em; vertical-align: middle;"><path fill="currentColor" d="M496 350.7c-9.6-13.6-28-16.5-34.6-16.4-3.5.1-40.4 1-52.5-16.1 15.6-25.8 52.5-98.3 52.5-149.3 0-51-17.6-96-41.2-124.6C393.5 12 331 0 248 0 165 0 102.5 12 75.8 44.3 52.2 72.9 34.6 117.9 34.6 168.9c0 51 36.9 123.5 52.5 149.3-12.1 17-48.9 16.2-52.5 16.1-6.6-.1-25 2.8-34.6 16.4-15 21.2-17 38.3 2 48.7 15.6 8.5 35 12.5 53.6 14.2 3.8.3 4.2 4.1 3.5 6.9-3.2 12.7-18.4 20-21.6 22-8.5 5.2-11.4 11.2-11.4 13.5v.3c0 9.2 16.1 19.8 41.1 27.2C89 489.6 130 512 248 512c118 0 159-22.4 180.8-28.5 25-7.4 41.1-18 41.1-27.2v-.3c0-2.3-2.9-8.3-11.4-13.5-3.2-2-18.4-9.3-21.6-22-.7-2.8-.3-6.6 3.5-6.9 18.6-1.7 38-5.7 53.6-14.2 19-10.4 17-27.5 2-48.7z"/></svg>' }
                    ];
                    
                    const safeId = card.id.replace(/[^a-zA-Z0-9]/g, '');
                    const mergedInto = m.mergedInto || {};
                    const childrenPlatforms = Object.keys(mergedInto).filter(child => 
                        activePlatforms.includes(child) && activePlatforms.includes(mergedInto[child])
                    );

                    platforms.forEach(p => {
                        if (childrenPlatforms.includes(p.id)) return;
                        
                        const iconEl = document.createElement('div');
                        iconEl.innerHTML = p.svg;
                        iconEl.style.display = 'flex';
                        iconEl.style.alignItems = 'center';
                        iconEl.style.justifyContent = 'center';
                        iconEl.style.fontSize = '14px';
                        iconEl.title = p.id;
                        iconEl.style.cursor = 'pointer';
                        iconEl.style.transition = 'all 0.15s ease';
                        
                        const cssViewId = p.id.replace(/[^a-zA-Z0-9]/g, '');
                        iconEl.style.viewTransitionName = `p-ico-${safeId}-${cssViewId}`;
                        
                        const isActive = activePlatforms.includes(p.id);
                        
                        const setSnapActive = () => {
                            iconEl.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" style="width: 1.1em; height: 1.1em; vertical-align: middle; filter: drop-shadow(0 1px 3px rgba(0,0,0,0.15));"><rect width="512" height="512" rx="112" fill="#FFFC00"/><path fill="#FFF" stroke="#172b4d" stroke-width="12" stroke-linecap="round" stroke-linejoin="round" transform="translate(65, 60) scale(0.75)" d="M496 350.7c-9.6-13.6-28-16.5-34.6-16.4-3.5.1-40.4 1-52.5-16.1 15.6-25.8 52.5-98.3 52.5-149.3 0-51-17.6-96-41.2-124.6C393.5 12 331 0 248 0 165 0 102.5 12 75.8 44.3 52.2 72.9 34.6 117.9 34.6 168.9c0 51 36.9 123.5 52.5 149.3-12.1 17-48.9 16.2-52.5 16.1-6.6-.1-25 2.8-34.6 16.4-15 21.2-17 38.3 2 48.7 15.6 8.5 35 12.5 53.6 14.2 3.8.3 4.2 4.1 3.5 6.9-3.2 12.7-18.4 20-21.6 22-8.5 5.2-11.4 11.2-11.4 13.5v.3c0 9.2 16.1 19.8 41.1 27.2C89 489.6 130 512 248 512c118 0 159-22.4 180.8-28.5 25-7.4 41.1-18 41.1-27.2v-.3c0-2.3-2.9-8.3-11.4-13.5-3.2-2-18.4-9.3-21.6-22-.7-2.8-.3-6.6 3.5-6.9 18.6-1.7 38-5.7 53.6-14.2 19-10.4 17-27.5 2-48.7z"/></svg>';
                        };
                        
                        if (isActive) {
                            if (p.id === 'Snapchat') {
                                setSnapActive();
                            } else {
                                iconEl.style.color = p.color;
                            }
                            iconEl.style.opacity = '1';
                            iconEl.style.transform = 'scale(1.15)';
                            if (p.id === 'IG') iconEl.style.filter = `drop-shadow(0 0 2px ${p.color})`;
                        } else {
                            iconEl.style.color = '#7A869A';
                            iconEl.style.opacity = isAnyActive ? '0.3' : '0.6';
                        }
                        
                        iconEl.onmouseenter = () => {
                            if (!isActive) {
                                iconEl.style.transform = 'scale(1.1)';
                                if (p.id === 'Snapchat') {
                                    setSnapActive();
                                    iconEl.style.color = '';
                                } else {
                                    iconEl.style.color = p.color;
                                }
                                iconEl.style.opacity = '0.8';
                            }
                        };
                        
                        iconEl.onmouseleave = () => {
                            if (!isActive) {
                                iconEl.style.transform = 'scale(1)';
                                iconEl.innerHTML = p.svg;
                                iconEl.style.color = '#7A869A';
                                iconEl.style.opacity = isAnyActive ? '0.3' : '0.6';
                            }
                        };
                        
                        if(iconEl) iconEl.onclick = (e) => {
                            e.stopPropagation();
                            const liveCard = activeBoard.lists.flatMap(la => la.cards).find(ca => ca.id === card.id);
                            if (liveCard) {
                                if (!liveCard.adsMetrics) liveCard.adsMetrics = {};
                                let mPlats = Array.isArray(liveCard.adsMetrics.platforms) ? [...liveCard.adsMetrics.platforms] : (liveCard.adsMetrics.platform ? [liveCard.adsMetrics.platform] : []);
                                
                                if (mPlats.includes(p.id)) {
                                    mPlats = mPlats.filter(id => id !== p.id);
                                } else {
                                    mPlats.push(p.id);
                                    if (!liveCard.adsMetrics.spends) liveCard.adsMetrics.spends = { ...spendsObj };
                                    if (liveCard.adsMetrics.spends[p.id] === undefined) liveCard.adsMetrics.spends[p.id] = 0;
                                }
                                
                                liveCard.adsMetrics.platforms = mPlats;
                                liveCard.adsMetrics.platform = mPlats.length > 0 ? mPlats[0] : null;
                                
                                m.platforms = liveCard.adsMetrics.platforms;
                                m.platform = liveCard.adsMetrics.platform;
                                
                                let total = 0;
                                mPlats.forEach(pId => {
                                    const v = (liveCard.adsMetrics.spends || {})[pId];
                                    if (v) total += parseFloat(v);
                                });
                                liveCard.adsMetrics.spend = liveCard.adsMetrics.taxEnabled ? total * 1.15 : total;
                                
                                const performUpdate = () => {
                                    saveState();
                                    render();
                                };

                                if (document.startViewTransition) {
                                    document.startViewTransition(() => performUpdate());
                                } else {
                                    performUpdate();
                                }
                            }
                        };
                        
                        if (isActive) {
                            const groupEl = document.createElement('div');
                            groupEl.style.display = 'flex';
                            groupEl.style.alignItems = 'center';
                            groupEl.style.gap = '4px';
                            groupEl.style.order = activePlatforms.indexOf(p.id);
                            
                            const cssViewId = p.id.replace(/[^a-zA-Z0-9]/g, '');
                            groupEl.style.viewTransitionName = `p-group-${safeId}-${cssViewId}`;
                            
                            iconEl.draggable = true;
                            iconEl.ondragstart = (e) => {
                                e.stopPropagation();
                                e.dataTransfer.setData('application/json', JSON.stringify({ action: 'merge', sourceId: p.id, cardId: card.id }));
                                e.dataTransfer.effectAllowed = 'move';
                                setTimeout(() => iconEl.style.opacity = '0.5', 0);
                            };
                            iconEl.ondragend = (e) => {
                                e.stopPropagation();
                                iconEl.style.opacity = '1';
                            };
                            
                            const handleDragOver = (e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                e.dataTransfer.dropEffect = 'move';
                            };
                            groupEl.ondragenter = handleDragOver;
                            groupEl.ondragover = handleDragOver;
                            groupEl.ondrop = (e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                groupEl.style.transform = 'scale(1)';
                                try {
                                    const pending = JSON.parse(e.dataTransfer.getData('application/json'));
                                    if (pending.cardId === card.id && pending.sourceId !== p.id) {
                                        const liveCard = activeBoard.lists.flatMap(la => la.cards).find(ca => ca.id === card.id);
                                        if (!liveCard) return;
                                        
                                        if (pending.action === 'merge') {
                                            if (!liveCard.adsMetrics) liveCard.adsMetrics = {};
                                            if (!liveCard.adsMetrics.mergedInto) liveCard.adsMetrics.mergedInto = {};
                                            if (!liveCard.adsMetrics.spends) liveCard.adsMetrics.spends = { ...spendsObj };
                                            
                                            const src = pending.sourceId;
                                            const tgt = p.id;
                                            
                                            Object.keys(liveCard.adsMetrics.mergedInto).forEach(childId => {
                                                if (liveCard.adsMetrics.mergedInto[childId] === src) {
                                                    liveCard.adsMetrics.mergedInto[childId] = tgt;
                                                }
                                            });
                                            liveCard.adsMetrics.mergedInto[src] = tgt;
                                            
                                            // Merging paths stored, values kept separate in 'spends' to prevent loss on un-merge.
                                            
                                            let total = 0;
                                            const activePlats = liveCard.adsMetrics.platforms || [];
                                            activePlats.forEach(pId => {
                                                const v = (liveCard.adsMetrics.spends || {})[pId];
                                                if (v) total += parseFloat(v);
                                            });
                                            liveCard.adsMetrics.spend = liveCard.adsMetrics.taxEnabled ? total * 1.15 : total;
                                            
                                            const performUpdate = () => { if (document.activeElement) document.activeElement.blur(); saveState(); render(); };
                                            if (document.startViewTransition) document.startViewTransition(() => performUpdate());
                                            else performUpdate();
                                        } else if (pending.action === 'reorder') {
                                            if (!liveCard.adsMetrics) return;
                                            let mPlats = Array.isArray(liveCard.adsMetrics.platforms) ? [...liveCard.adsMetrics.platforms] : [];
                                            const fromIdx = mPlats.indexOf(pending.sourceId);
                                            const toIdx = mPlats.indexOf(p.id);
                                            if (fromIdx > -1 && toIdx > -1) {
                                                mPlats.splice(fromIdx, 1);
                                                mPlats.splice(toIdx, 0, pending.sourceId);
                                                liveCard.adsMetrics.platforms = mPlats;
                                                liveCard.adsMetrics.platform = mPlats.length > 0 ? mPlats[0] : null;
                                                const performUpdate = () => { if (document.activeElement) document.activeElement.blur(); saveState(); render(); };
                                                if (document.startViewTransition) document.startViewTransition(() => performUpdate());
                                                else performUpdate();
                                            }
                                        }
                                    }
                                } catch(err) {}
                            };
                            
                            groupEl.appendChild(iconEl);
                            
                            // Append ALL children of this target
                            const myChildren = childrenPlatforms.filter(childId => mergedInto[childId] === p.id);
                            myChildren.forEach(childId => {
                                const childData = platforms.find(x => x.id === childId);
                                if (!childData) return;
                                
                                const childIcon = document.createElement('div');
                                childIcon.innerHTML = childData.svg;
                                childIcon.style.display = 'flex';
                                childIcon.style.alignItems = 'center';
                                childIcon.style.justifyContent = 'center';
                                childIcon.style.fontSize = '14px';
                                childIcon.title = `Drag out to unmerge ${childData.id}`;
                                childIcon.style.cursor = 'grab';
                                childIcon.style.color = childData.color;
                                childIcon.style.filter = `drop-shadow(0 0 2px ${childData.color})`;
                                childIcon.style.transform = 'scale(1.15)';
                                childIcon.style.transition = 'all 0.15s ease';
                                childIcon.style.viewTransitionName = `p-ico-${safeId}-${childData.id.replace(/[^a-zA-Z0-9]/g, '')}`;
                                
                                childIcon.draggable = true;
                                childIcon.ondragstart = (e) => {
                                    e.stopPropagation();
                                    e.dataTransfer.effectAllowed = 'move';
                                    e.dataTransfer.setData('text/plain', 'unmerge');
                                    e.dataTransfer.setData('application/json', JSON.stringify({ action: 'unmerge_child', childId, cardId: card.id }));
                                    setTimeout(() => childIcon.style.opacity = '0', 0);
                                };
                                childIcon.ondragend = (e) => {
                                    e.stopPropagation();
                                    childIcon.style.opacity = '1';
                                    const liveCard = activeBoard.lists.flatMap(la => la.cards).find(ca => ca.id === card.id);
                                    if (liveCard && liveCard.adsMetrics && liveCard.adsMetrics.mergedInto) {
                                        delete liveCard.adsMetrics.mergedInto[childId];
                                        const performUpdate = () => { if (document.activeElement) document.activeElement.blur(); saveState(); render(); };
                                        if (document.startViewTransition) document.startViewTransition(() => performUpdate());
                                        else performUpdate();
                                    }
                                };
                                
                                if(childIcon) childIcon.onclick = (e) => {
                                    e.stopPropagation();
                                    const liveCard = activeBoard.lists.flatMap(la => la.cards).find(ca => ca.id === card.id);
                                    if (liveCard && liveCard.adsMetrics) {
                                        if (liveCard.adsMetrics.mergedInto) delete liveCard.adsMetrics.mergedInto[childId];
                                        liveCard.adsMetrics.platforms = liveCard.adsMetrics.platforms.filter(x => x !== childId);
                                        const performUpdate = () => { if (document.activeElement) document.activeElement.blur(); saveState(); render(); };
                                        if (document.startViewTransition) document.startViewTransition(() => performUpdate());
                                        else performUpdate();
                                    }
                                };
                                
                                groupEl.appendChild(childIcon);
                            });
                            
                            const spendDiv = document.createElement('div');
                            spendDiv.style.background = '#f4f5f7';
                            spendDiv.style.color = '#172b4d';
                            spendDiv.style.padding = '3px 6px';
                            spendDiv.style.borderRadius = '5px';
                            spendDiv.style.fontSize = '11px';
                            spendDiv.style.fontWeight = '700';
                            spendDiv.style.border = '1px solid #dfe1e6';
                            spendDiv.style.display = 'flex';
                            spendDiv.style.alignItems = 'center';
                            spendDiv.style.gap = '3px';
                            spendDiv.title = 'Drag by price to reorder';
                            spendDiv.style.cursor = 'grab';
                            
                            spendDiv.draggable = true;
                            spendDiv.ondragstart = (e) => {
                                e.stopPropagation();
                                e.dataTransfer.setData('application/json', JSON.stringify({ action: 'reorder', sourceId: p.id, cardId: card.id }));
                                e.dataTransfer.effectAllowed = 'move';
                                e.dataTransfer.setDragImage(groupEl, 0, 0);
                                setTimeout(() => groupEl.style.opacity = '0.5', 0);
                            };
                            spendDiv.ondragend = (e) => {
                                e.stopPropagation();
                                groupEl.style.opacity = '1';
                            };
                            
                            spendDiv.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1124.14 1256.39" style="width: 0.9em; height: 0.9em; vertical-align: middle;"><path fill="#231f20" d="M699.62,1113.02h0c-20.06,44.48-33.32,92.75-38.4,143.37l424.51-90.24c20.06-44.47,33.31-92.75,38.4-143.37l-424.51,90.24Z"></path><path fill="#231f20" d="M1085.73,895.8c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.33v-135.2l292.27-62.11c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.27V66.13c-50.67,28.45-95.67,66.32-132.25,110.99v403.35l-132.25,28.11V0c-50.67,28.44-95.67,66.32-132.25,110.99v525.69l-295.91,62.88c-20.06,44.47-33.33,92.75-38.42,143.37l334.33-71.05v170.26l-358.3,76.14c-20.06,44.47-33.32,92.75-38.4,143.37l375.04-79.7c30.53-6.35,56.77-24.4,73.83-49.24l68.78-101.97v-.02c7.14-10.55,11.3-23.27,11.3-36.97v-149.98l132.25-28.11v270.4l424.53-90.28Z"></path></svg>`;
                            
                            const formatSpend = (val) => {
                                const parsed = parseFloat(val);
                                if (isNaN(parsed)) return '';
                                return parsed.toLocaleString('en-US', { maximumFractionDigits: 2 });
                            };

                            const spendInput = document.createElement('input');
                            spendInput.type = 'text';

                            const getDisplaySpend = () => {
                                let sum = parseFloat(spendsObj[p.id]) || 0;
                                myChildren.forEach(childId => { sum += parseFloat(spendsObj[childId]) || 0; });
                                return sum;
                            };

                            spendInput.value = formatSpend(getDisplaySpend());
                            spendInput.placeholder = '0';
                            spendInput.style.border = 'none';
                            spendInput.style.background = 'transparent';
                            spendInput.style.color = 'inherit';
                            spendInput.style.fontWeight = 'inherit';
                            spendInput.style.outline = 'none';
                            
                            const adjustWidth = () => {
                                spendInput.style.width = Math.max(48, (spendInput.value.length * 7) + 5) + 'px';
                            };
                            adjustWidth();

                            spendInput.style.padding = '0';
                            spendInput.style.margin = '0';
                            spendInput.style.textAlign = 'right';
                            
                            if(spendInput) spendInput.onclick = (e) => e.stopPropagation();
                            spendInput.ondragover = (e) => e.preventDefault();
                            spendInput.ondrop = (e) => e.preventDefault();
                            
                            spendInput.onfocus = () => { 
                                const s = getDisplaySpend();
                                spendInput.value = s > 0 ? s : ''; 
                                adjustWidth();
                            };
                            spendInput.onblur = () => { 
                                spendInput.value = formatSpend(getDisplaySpend()); 
                                adjustWidth();
                            };
                            spendInput.oninput = (e) => {
                                adjustWidth();
                                const liveCard = activeBoard.lists.flatMap(la => la.cards).find(ca => ca.id === card.id);
                                if (liveCard) {
                                    if (!liveCard.adsMetrics) liveCard.adsMetrics = {};
                                    if (!liveCard.adsMetrics.spends) liveCard.adsMetrics.spends = { ...spendsObj };
                                    
                                    const raw = parseFloat(e.target.value.replace(/,/g, ''));
                                    liveCard.adsMetrics.spends[p.id] = !isNaN(raw) ? raw : undefined;
                                    spendsObj[p.id] = liveCard.adsMetrics.spends[p.id];
                                    
                                    myChildren.forEach(childId => {
                                        liveCard.adsMetrics.spends[childId] = 0;
                                        spendsObj[childId] = 0;
                                    });
                                    
                                    let total = 0;
                                    const activePlats = liveCard.adsMetrics.platforms || [];
                                    activePlats.forEach(pId => {
                                        const v = (liveCard.adsMetrics.spends || {})[pId];
                                        if (v) total += parseFloat(v);
                                    });
                                    liveCard.adsMetrics.spend = liveCard.adsMetrics.taxEnabled ? total * 1.15 : total;
                                    
                                    m.spends = liveCard.adsMetrics.spends;
                                    saveState();
                                    if (card.updateReadonlyBadges) card.updateReadonlyBadges();
                                }
                            };
                            
                            spendDiv.appendChild(spendInput);
                            groupEl.appendChild(spendDiv);
                            activePlatWrap.appendChild(groupEl);
                        } else {
                            inactiveIconsDrawer.appendChild(iconEl);
                        }
                    });
                    if (activePlatWrap.children.length > 0) {
                        badgeWrap.appendChild(activePlatWrap);
                    }
                    if (inactiveIconsDrawer.children.length > 0) {
                        badgeWrap.appendChild(inactivePlatWrap);
                    }
                    
                    const statsWrap = document.createElement('div');
                    statsWrap.style.display = 'flex';
                    statsWrap.style.flexDirection = 'column';
                    statsWrap.style.gap = '8px';
                    statsWrap.style.marginTop = '8px';
                    statsWrap.style.paddingTop = '8px';
                    statsWrap.style.borderTop = '1px solid #ebecf0';
                    statsWrap.style.width = '100%';
                    statsWrap.style.fontSize = '12px';
                    statsWrap.style.fontWeight = '600';

                    const row1 = document.createElement('div');
                    row1.style.display = 'flex';
                    row1.style.flexWrap = 'wrap';
                    row1.style.gap = '6px';
                    row1.style.alignItems = 'center';

                    const row2 = document.createElement('div');
                    row2.style.display = 'flex';
                    row2.style.justifyContent = 'space-between';
                    row2.style.alignItems = 'flex-start';
                    row2.style.width = '100%';

                    const row2Left = document.createElement('div');
                    row2Left.style.display = 'flex';
                    row2Left.style.flexDirection = 'column';
                    row2Left.style.gap = '6px';
                    row2Left.style.alignItems = 'flex-start';

                    const formatNum = (v) => {
                        const parsed = parseFloat(v);
                        if (isNaN(parsed)) return '';
                        return parsed.toLocaleString('en-US', { maximumFractionDigits: 2 });
                    };

                    if (!document.getElementById('ads-hud-tooltip')) {
                        const style = document.createElement('style');
                        style.textContent = `
                            #ads-hud-tooltip {
                                position: fixed;
                                background: #172b4d;
                                color: #ffffff;
                                padding: 6px 10px;
                                border-radius: 4px;
                                font-size: 11.5px;
                                font-weight: 500;
                                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                                pointer-events: none;
                                z-index: 999999;
                                opacity: 0;
                                transition: opacity 0.1s ease, transform 0.1s ease;
                                white-space: nowrap;
                                box-shadow: 0 4px 8px rgba(0,0,0,0.15);
                                transform: translate(-50%, calc(-100% - 4px));
                            }
                            #ads-hud-tooltip::after {
                                content: '';
                                position: absolute;
                                top: 100%;
                                left: 50%;
                                transform: translateX(-50%);
                                border-width: 5px;
                                border-style: solid;
                                border-color: #172b4d transparent transparent transparent;
                            }
                            #ads-hud-tooltip.active {
                                opacity: 1;
                                transform: translate(-50%, calc(-100% - 8px));
                            }
                        `;
                        document.head.appendChild(style);
                        const tt = document.createElement('div');
                        tt.id = 'ads-hud-tooltip';
                        document.body.appendChild(tt);
                    }

                    const attachTooltip = (element, text) => {
                        if (!text) return;
                        if(element) element.addEventListener('mouseenter', () => {
                            const tt = document.getElementById('ads-hud-tooltip');
                            if (!tt) return;
                            tt.innerHTML = text;
                            const rect = element.getBoundingClientRect();
                            tt.style.left = (rect.left + rect.width / 2) + 'px';
                            tt.style.top = rect.top + 'px';
                            tt.classList.add('active');
                        });
                        if(element) element.addEventListener('mouseleave', () => {
                            const tt = document.getElementById('ads-hud-tooltip');
                            if (tt) tt.classList.remove('active');
                        });
                        if(element) element.addEventListener('click', () => {
                            const tt = document.getElementById('ads-hud-tooltip');
                            if (tt) tt.classList.remove('active');
                        });
                        element.removeAttribute('title');
                    };

                    const createInputBadge = (iconStr, bg, color, initVal, onInputCallback, onIconClick, tooltipText) => {
                        const b = document.createElement('div');
                        if (tooltipText) attachTooltip(b, tooltipText);
                        b.style.background = bg;
                        b.style.color = color;
                        b.style.padding = '4px 8px';
                        b.style.borderRadius = '6px';
                        b.style.border = `1px solid ${color}33`;
                        b.style.display = 'flex';
                        b.style.alignItems = 'center';
                        b.style.gap = '4px';

                        const span = document.createElement('span');
                        span.textContent = iconStr;

                        const inp = document.createElement('input');
                        if (onIconClick) {
                            span.style.cursor = 'pointer';
                            span.style.userSelect = 'none';
                            span.title = 'Click to toggle mode';
                            if(span) span.onclick = (e) => {
                                e.stopPropagation();
                                onIconClick(span, inp);
                            };
                        }
                        b.appendChild(span);
                        inp.type = 'text';
                        inp.value = formatNum(initVal);
                        inp.placeholder = '0';
                        inp.style.border = 'none';
                        inp.style.background = 'transparent';
                        inp.style.color = 'inherit';
                        inp.style.fontWeight = 'inherit';
                        inp.style.outline = 'none';
                        inp.style.padding = '0';
                        inp.style.margin = '0';
                        inp.style.textAlign = 'right';

                        const adjustW = () => { inp.style.width = Math.max(30, (inp.value.length * 7.5) + 5) + 'px'; };
                        adjustW();

                        if(inp) inp.onclick = (e) => e.stopPropagation();
                        inp.onfocus = () => { inp.value = initVal !== undefined && initVal !== 0 ? initVal : ''; adjustW(); };
                        inp.onblur = () => { inp.value = formatNum(initVal); adjustW(); };

                        inp.oninput = (e) => {
                            adjustW();
                            const sanitized = e.target.value.replace(/[^0-9.]/g, '');
                            if (sanitized !== e.target.value) e.target.value = sanitized;
                            
                            const parsed = parseFloat(sanitized);
                            initVal = !isNaN(parsed) ? parsed : 0;
                            
                            const liveCard = activeBoard.lists.flatMap(la => la.cards).find(ca => ca.id === card.id);
                            if (liveCard) {
                                if (!liveCard.adsMetrics) liveCard.adsMetrics = {};
                                onInputCallback(liveCard.adsMetrics, initVal);
                                saveState();
                                if (card.updateReadonlyBadges) card.updateReadonlyBadges();
                            }
                        };
                        b.appendChild(inp);
                        return { badge: b, input: inp };
                    };

                    const revObj = createInputBadge('💰', '#e3fcef', '#006644', m.revenue || 0, (metrics, val) => {
                        metrics.revenue = val;
                        m.revenue = val;
                    }, null, 'Total Revenue');

                    let costIsPct = m.costIsPercentage === true;
                    const costObj = createInputBadge(costIsPct ? '⚙️ %' : '⚙️', '#ffebe6', '#bf2600', m.cost || 0, (metrics, val) => {
                        metrics.cost = val;
                        m.cost = val;
                    }, (span, inp) => {
                        costIsPct = !costIsPct;
                        m.costIsPercentage = costIsPct;
                        span.textContent = costIsPct ? '⚙️ %' : '⚙️';
                        const liveCard = activeBoard.lists.flatMap(la => la.cards).find(ca => ca.id === card.id);
                        if (liveCard && liveCard.adsMetrics) {
                            liveCard.adsMetrics.costIsPercentage = costIsPct;
                            saveState();
                            if (card.updateReadonlyBadges) card.updateReadonlyBadges();
                        }
                    }, 'Cost of Goods / Profit Margin');

                    calculatorBadge = document.createElement('div');
                    attachTooltip(calculatorBadge, 'Advanced Margin Calculator');
                    calculatorBadge.style.background = 'rgba(9, 30, 66, 0.04)';
                    calculatorBadge.style.color = '#172b4d';
                    calculatorBadge.style.padding = '2px 6px';
                    calculatorBadge.style.borderRadius = '6px';
                    calculatorBadge.style.display = 'flex';
                    calculatorBadge.style.alignItems = 'center';
                    calculatorBadge.style.cursor = 'pointer';
                    calculatorBadge.style.border = '1px solid rgba(9, 30, 66, 0.08)';
                    calculatorBadge.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:3px;"><rect width="16" height="20" x="4" y="2" rx="2"></rect><line x1="8" x2="16" y1="6" y2="6"></line><line x1="16" x2="16" y1="14" y2="14.01"></line><line x1="16" x2="16" y1="18" y2="18.01"></line><line x1="12" x2="12" y1="14" y2="14.01"></line><line x1="12" x2="12" y1="18" y2="18.01"></line><line x1="8" x2="8" y1="14" y2="14.01"></line><line x1="8" x2="8" y1="18" y2="18.01"></line></svg><span style="font-weight:600; font-size:10px; letter-spacing:0.5px;">KPI</span>`;
                    calculatorBadge.onmouseenter = () => calculatorBadge.style.background = 'rgba(9, 30, 66, 0.08)';
                    calculatorBadge.onmouseleave = () => calculatorBadge.style.background = 'rgba(9, 30, 66, 0.04)';
                    if(calculatorBadge) calculatorBadge.onclick = (e) => {
                        e.stopPropagation();
                        if(window.openAdsCalculatorModal) window.openAdsCalculatorModal(card.id);
                    };

                    const roasBadge = document.createElement('div');
                    attachTooltip(roasBadge, 'Current ROAS (Return on Ad Spend)');
                    roasBadge.style.background = '#deebff';
                    roasBadge.style.color = '#0747a6';
                    roasBadge.style.padding = '4px 8px';
                    roasBadge.style.borderRadius = '6px';
                    roasBadge.style.display = 'flex';
                    roasBadge.style.alignItems = 'center';

                    const grossBadge = document.createElement('div');
                    attachTooltip(grossBadge, 'Gross Profit (Revenue - Ad Spend)');
                    grossBadge.style.background = '#e6fcff';
                    grossBadge.style.color = '#006644';
                    grossBadge.style.padding = '4px 8px';
                    grossBadge.style.borderRadius = '6px';
                    grossBadge.style.display = 'flex';
                    grossBadge.style.alignItems = 'center';

                    const netBadge = document.createElement('div');
                    attachTooltip(netBadge, 'Net Profit (Revenue - Spend - Cost)');
                    netBadge.style.background = '#eae6ff';
                    netBadge.style.color = '#403294';
                    netBadge.style.padding = '4px 8px';
                    netBadge.style.borderRadius = '6px';
                    netBadge.style.display = 'flex';
                    netBadge.style.alignItems = 'center';

                    const breakevenBadge = document.createElement('div');
                    attachTooltip(breakevenBadge, 'Breakeven ROAS (Minimum return to be profitable)');
                    breakevenBadge.style.background = '#fff0b3';
                    breakevenBadge.style.color = '#d97008';
                    breakevenBadge.style.padding = '4px 8px';
                    breakevenBadge.style.borderRadius = '6px';
                    breakevenBadge.style.display = 'flex';
                    breakevenBadge.style.alignItems = 'center';

                    const taxBadge = document.createElement('div');
                    const isTax = m.taxEnabled === true;
                    taxBadge.style.background = isTax ? '#fee2e2' : '#f4f5f7';
                    taxBadge.style.color = isTax ? '#dc2626' : '#5e6c84';
                    taxBadge.style.padding = '4px 8px';
                    taxBadge.style.borderRadius = '6px';
                    taxBadge.style.border = isTax ? '1px solid #ef4444' : '1px solid #5e6c8433';
                    taxBadge.style.cursor = 'pointer';
                    taxBadge.style.display = 'flex';
                    taxBadge.style.alignItems = 'center';
                    taxBadge.style.gap = '4px';
                    attachTooltip(taxBadge, 'Add 15% Tax to Ad Spend');
                    
                    if(taxBadge) taxBadge.onclick = (e) => {
                        e.stopPropagation();
                        m.taxEnabled = !m.taxEnabled;
                        const liveCard = activeBoard.lists.flatMap(la => la.cards).find(ca => ca.id === card.id);
                        if (liveCard && liveCard.adsMetrics) {
                            liveCard.adsMetrics.taxEnabled = m.taxEnabled;
                            
                            let baseTotal = 0;
                            const activePlats = liveCard.adsMetrics.platforms || [];
                            activePlats.forEach(pId => {
                                const v = (liveCard.adsMetrics.spends || {})[pId];
                                if (v) baseTotal += parseFloat(v);
                            });
                            const finalTotal = m.taxEnabled ? baseTotal * 1.15 : baseTotal;
                            liveCard.adsMetrics.spend = finalTotal;
                            
                            saveState();
                            if (card.updateReadonlyBadges) card.updateReadonlyBadges();
                            if (card.adsTotalSpendEl) card.adsTotalSpendEl.innerText = formatNum(finalTotal);
                            
                            taxBadge.style.background = m.taxEnabled ? '#fee2e2' : '#f4f5f7';
                            taxBadge.style.color = m.taxEnabled ? '#dc2626' : '#5e6c84';
                            taxBadge.style.border = m.taxEnabled ? '1px solid #ef4444' : '1px solid #5e6c8433';
                        }
                    };

                    const toggleBadge = document.createElement('div');
                    const isMetricsExpanded = m.metricsExpanded === true;
                    toggleBadge.style.cursor = 'pointer';
                    toggleBadge.style.borderRadius = '6px';
                    toggleBadge.style.background = isMetricsExpanded ? '#e9f2ff' : '#f4f5f7';
                    toggleBadge.style.color = isMetricsExpanded ? '#0c66e4' : '#5e6c84';
                    toggleBadge.style.border = isMetricsExpanded ? '1px solid #c7dfff' : '1px solid #dfe1e6';
                    toggleBadge.style.display = 'inline-flex';
                    toggleBadge.style.alignItems = 'center';
                    toggleBadge.style.overflow = 'hidden';
                    toggleBadge.style.whiteSpace = 'nowrap';
                    toggleBadge.style.boxSizing = 'border-box';
                    toggleBadge.style.transition = 'all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275)';
                    toggleBadge.title = isMetricsExpanded ? 'Hide Tracker Metrics' : 'Show Tracker Metrics';
                    
                    toggleBadge.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line></svg>`;

                    if(toggleBadge) toggleBadge.onclick = (e) => {
                        e.stopPropagation();
                        m.metricsExpanded = !m.metricsExpanded;
                        const liveCard = activeBoard.lists.flatMap(la => la.cards).find(ca => ca.id === card.id);
                        if (liveCard && liveCard.adsMetrics) liveCard.adsMetrics.metricsExpanded = m.metricsExpanded;
                        saveState();
                        
                        statsWrap.style.display = m.metricsExpanded ? 'flex' : 'none';
                        toggleBadge.style.background = m.metricsExpanded ? '#e9f2ff' : '#f4f5f7';
                        toggleBadge.style.color = m.metricsExpanded ? '#0c66e4' : '#5e6c84';
                        toggleBadge.style.border = m.metricsExpanded ? '1px solid #c7dfff' : '1px solid #dfe1e6';
                        toggleBadge.title = m.metricsExpanded ? 'Hide Tracker Metrics' : 'Show Tracker Metrics';
                        toggleBadge.style.marginBottom = m.metricsExpanded ? '6px' : '0';
                        
                        setTimeout(render, 10);
                    };

                    card.updateReadonlyBadges = () => {
                        const ls = activeBoard.lists.flatMap(la => la.cards).find(ca => ca.id === card.id);
                        const metrics = (ls && ls.adsMetrics) ? ls.adsMetrics : m;
                        
                        const s = metrics.spend || 0;
                        const r = metrics.revenue || 0;
                        const rawCost = metrics.cost || 0;
                        const c = metrics.costIsPercentage ? (r * (rawCost / 100)) : rawCost;
                        
                        if (s === 0) {
                            toggleBadge.style.opacity = '0';
                            toggleBadge.style.maxWidth = '0px';
                            toggleBadge.style.padding = '0';
                            toggleBadge.style.margin = '0';
                            toggleBadge.style.borderWidth = '0';
                            toggleBadge.style.transform = 'scale(0.8) translateY(4px)';
                            statsWrap.style.display = 'none';
                        } else {
                            toggleBadge.style.opacity = '1';
                            toggleBadge.style.maxWidth = '40px';
                            toggleBadge.style.padding = '6px';
                            toggleBadge.style.borderWidth = '1px';
                            toggleBadge.style.transform = 'scale(1) translateY(0)';
                            toggleBadge.style.marginRight = '4px';
                            toggleBadge.style.marginBottom = metrics.metricsExpanded ? '6px' : '0';
                            statsWrap.style.display = metrics.metricsExpanded ? 'flex' : 'none';
                        }
                        
                        if (r === 0 && s === 0 && rawCost === 0 && !metrics.taxEnabled) {
                            row2.style.display = 'none';
                        } else {
                            row2.style.display = 'flex';
                        }
                        
                        const roas = s > 0 ? (r / s).toFixed(2) : '0.00';
                        const gross = r - s;
                        const net = r - s - c;
                        const margin = r > 0 ? ((net / r) * 100).toFixed(1) : '0.0';

                        let beRoas = '0.00';
                        if (metrics.costIsPercentage && rawCost > 0 && rawCost < 100) {
                            beRoas = (1 / ((100 - rawCost) / 100)).toFixed(2);
                        } else if (!metrics.costIsPercentage && r > 0 && r > rawCost) {
                            const beMargin = (r - rawCost) / r;
                            beRoas = beMargin > 0 ? (1 / beMargin).toFixed(2) : '0.00';
                        }

                        roasBadge.innerHTML = `<span style="margin-right:4px">🚀</span> <span>${roas}x</span>`;
                        grossBadge.innerHTML = `<span style="margin-right:4px">📈</span> <span>${formatNum(gross)}</span>`;
                        netBadge.innerHTML = `<span style="margin-right:4px">💎</span> <span>${formatNum(net)}</span> <span style="font-size:9.5px;opacity:0.8;margin-left:4px">(${margin}%)</span>`;
                        breakevenBadge.innerHTML = `<span style="font-size:10px;opacity:0.8;margin-right:4px">Breakeven</span> <span style="font-weight:700">${beRoas}x</span>`;
                        
                        if (metrics.taxEnabled) {
                            taxBadge.innerHTML = `<span style="display:flex;align-items:center;justify-content:center;height:14px;width:14px;">⚠️</span>`;
                        } else {
                            taxBadge.innerHTML = `<span style="display:flex;align-items:center;justify-content:center;height:14px;width:14px;opacity:0.7;">⚠️</span>`;
                        }
                    };

                    card.updateReadonlyBadges();

                    // Pushes subsequent cost and tax badges to the right edge
                    revObj.badge.style.marginRight = 'auto';
                    
                    // Removed calculatorBadge from row1
                    row1.appendChild(revObj.badge);
                    row1.appendChild(costObj.badge);
                    row1.appendChild(taxBadge);
                    
                    row2Left.appendChild(roasBadge);
                    row2Left.appendChild(grossBadge);
                    row2Left.appendChild(netBadge);
                    
                    row2.appendChild(row2Left);
                    row2.appendChild(breakevenBadge);

                    statsWrap.appendChild(row1);
                    statsWrap.appendChild(row2);

                    badgeWrap.appendChild(toggleBadge);
                    badgeWrap.appendChild(statsWrap);
                } else if (card.isPipedrive || list.pipedriveStageId) {
                    const pipedriveFooterWrap = document.createElement('div');
                    pipedriveFooterWrap.style.display = "flex";
                    pipedriveFooterWrap.style.alignItems = "center";
                    pipedriveFooterWrap.style.gap = "6px";

                    const addSubtitleFooterBtn = document.createElement('div');
                    addSubtitleFooterBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>';
                    addSubtitleFooterBtn.style.cursor = 'pointer';
                    addSubtitleFooterBtn.style.color = '#7A869A';
                    addSubtitleFooterBtn.style.background = '#f4f5f7';
                    addSubtitleFooterBtn.style.padding = '4px';
                    addSubtitleFooterBtn.style.borderRadius = '50%';
                    addSubtitleFooterBtn.style.display = 'flex';
                    addSubtitleFooterBtn.style.alignItems = 'center';
                    addSubtitleFooterBtn.style.justifyContent = 'center';
                    addSubtitleFooterBtn.title = 'Add Subtitle';
                    addSubtitleFooterBtn.style.transition = 'all 0.2s ease';
                    
                    if (!activeBoard.cardSubtitles || !activeBoard.cardSubtitles[card.id]) {
                        addSubtitleFooterBtn.style.display = 'flex';
                    } else {
                        addSubtitleFooterBtn.style.display = 'none';
                    }

                    addSubtitleFooterBtn.onclick = (e) => {
                        e.stopPropagation();
                        if (subtitleTextWrap) {
                            subtitleTextWrap.style.display = 'block';
                            addSubtitleFooterBtn.style.display = 'none';
                            subtitleTextWrap.contentEditable = 'true';
                            setTimeout(() => subtitleTextWrap.focus(), 10);
                            if (subtitleTextWrap.textContent === 'Add subtitle...') {
                                subtitleTextWrap.textContent = '';
                            }
                        }
                    };

                    pipedriveFooterWrap.appendChild(addSubtitleFooterBtn);
                    badgeWrap.appendChild(pipedriveFooterWrap);
                    
                    if (subtitleTextWrap) {
                        subtitleTextWrap._footerBtn = addSubtitleFooterBtn;
                    }
                }
            }
            
            let creationTimestamp = 0;
            let showAgeBadge = false;
            
            if (card.id && String(card.id).length === 24) {
                const hexTimestamp = card.id.substring(0, 8);
                creationTimestamp = parseInt(hexTimestamp, 16) * 1000;
                showAgeBadge = true;
            } else if (card.id && String(card.id).startsWith('pd_')) {
                if (card.pipedriveData && card.pipedriveData.add_time) {
                    creationTimestamp = new Date(card.pipedriveData.add_time).getTime();
                    showAgeBadge = true;
                }
            } else if (list.isClientHappiness || list.isMoneySmelling || !card.isTrello) {
                creationTimestamp = card.customCreationTimestamp;
                if (!creationTimestamp) {
                    const match = String(card.id).replace('loc_', '').match(/^\d{13}/);
                    if (match) {
                        creationTimestamp = parseInt(match[0], 10);
                    } else {
                        creationTimestamp = parseInt(String(card.id).replace('loc_', ''), 10);
                    }
                }
                
                if (!isNaN(creationTimestamp) && creationTimestamp > 1000000000000 && creationTimestamp < 2500000000000) {
                    showAgeBadge = true;
                } else {
                    creationTimestamp = 0;
                }
            }

            const needsTimeBadge = (card.isTrello || card.isPipedrive) && card.startTime && list.trackerType !== 'ads' && list.trackerType !== 'ads2';

            if (!badgeWrap && (needsTimeBadge || showAgeBadge)) {
                badgeWrap = document.createElement('div');
                badgeWrap.className = 'badges';
                badgeWrap.style.display = 'flex';
                badgeWrap.style.alignItems = 'center';
                badgeWrap.style.flexWrap = 'nowrap';
                badgeWrap.style.gap = '8px';
                badgeWrap.style.marginTop = '8px';
                badgeWrap.style.fontSize = '12px';
            }

            let createdTimeBadge = null;
            if (needsTimeBadge) {
                // Time in List Badge
                const timeBadge = document.createElement('div');
                timeBadge.className = 'badge badge-timer trello-clock';
                timeBadge.dataset.startTime = card.startTime;
                timeBadge.style.background = 'rgba(12, 102, 228, 0.08)';
                timeBadge.style.color = '#0c66e4';
                timeBadge.style.border = '1px solid rgba(12, 102, 228, 0.2)';
                timeBadge.style.padding = '2px 6px';
                timeBadge.style.borderRadius = '6px';
                timeBadge.style.display = 'flex';
                timeBadge.style.alignItems = 'center';
                
                const initialText = typeof formatTrelloTime === 'function' ? formatTrelloTime(card.startTime) : '0m';
                timeBadge.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:3px; flex-shrink: 0;"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg> <span class="clock-text" style="font-weight:600; letter-spacing:0.5px; font-size:10px; line-height: 1;">${initialText}</span>`;
                timeBadge.title = "Time spent in current list";
                createdTimeBadge = timeBadge;
            }
            
            if (badgeWrap) {
                let rightBadgeGroup = document.createElement('div');
                rightBadgeGroup.style.marginLeft = 'auto';
                rightBadgeGroup.style.display = 'flex';
                rightBadgeGroup.style.alignItems = 'center';
                rightBadgeGroup.style.gap = '2px';

                if (typeof subWrap !== 'undefined' && subWrap) {
                    rightBadgeGroup.appendChild(subWrap);
                }

                if (typeof calculatorBadge !== 'undefined' && calculatorBadge) {
                    rightBadgeGroup.appendChild(calculatorBadge);
                }
                
                if (createdTimeBadge) {
                    if (card.color === 'red') {
                        const fireBadge = document.createElement('span');
                        fireBadge.textContent = '🔥';
                        fireBadge.style.fontSize = '13px';
                        fireBadge.style.lineHeight = '1';
                        fireBadge.style.marginRight = '1px';
                        rightBadgeGroup.appendChild(fireBadge);
                    }
                    rightBadgeGroup.appendChild(createdTimeBadge);
                }
                
                if (showAgeBadge) {
                    const ageBadge = document.createElement('div');
                    ageBadge.className = 'badge badge-timer trello-age-clock';
                    if (list.isClientHappiness || list.isMoneySmelling) ageBadge.classList.add('hide-hours');
                    ageBadge.dataset.startTime = creationTimestamp;
                    
                    if (!activeBoard.clientHappinessData) activeBoard.clientHappinessData = {};
                    if (!activeBoard.cardColors) activeBoard.cardColors = {};
                    
                    const moneyColor = activeBoard.cardColors[card.id] || 'default';
                    const happinessColor = activeBoard.clientHappinessData[card.id] || 'default';
                    const activeColor = list.isClientHappiness ? happinessColor : moneyColor;
                    
                    let bgColor = 'rgba(9, 30, 66, 0.04)';
                    let txtColor = 'var(--text-color)';
                    let borderColor = 'rgba(9, 30, 66, 0.08)';
                    let badgeOpacity = '0.85';
                    
                    if (activeColor === 'green') {
                        bgColor = 'rgba(34, 160, 107, 0.15)'; 
                        txtColor = '#1f845a'; 
                        borderColor = 'rgba(34, 160, 107, 0.3)';
                        badgeOpacity = '1';
                    } else if (activeColor === 'yellow') {
                        bgColor = 'rgba(245, 205, 71, 0.2)'; 
                        txtColor = '#b38600'; 
                        borderColor = 'rgba(245, 205, 71, 0.4)';
                        badgeOpacity = '1';
                    } else if (activeColor === 'orange') {
                        bgColor = 'rgba(255, 152, 0, 0.15)'; 
                        txtColor = '#e65100'; 
                        borderColor = 'rgba(255, 152, 0, 0.3)';
                        badgeOpacity = '1';
                    } else if (activeColor === 'red') {
                        bgColor = 'rgba(201, 55, 44, 0.15)'; 
                        txtColor = '#c9372c'; 
                        borderColor = 'rgba(201, 55, 44, 0.3)';
                        badgeOpacity = '1';
                    }
                    
                    ageBadge.style.background = bgColor;
                    ageBadge.style.color = txtColor;
                    ageBadge.style.border = `1px solid ${borderColor}`;
                    ageBadge.style.padding = '4px 8px';
                    ageBadge.style.borderRadius = '6px';
                    ageBadge.style.opacity = badgeOpacity;
                    ageBadge.style.cursor = 'pointer';
                    ageBadge.style.position = 'relative';
                    ageBadge.style.display = 'flex';
                    ageBadge.style.alignItems = 'center';
                    
                    let ageEmoji = '';
                    const listIsMoney = list.isMoneySmelling || list.isNewClients;
                    if (listIsMoney) {
                        if (moneyColor === 'green') ageEmoji = `<span style="font-size:14px;line-height:1;margin-right:4px;">🔥</span>`;
                        else if (moneyColor === 'yellow') ageEmoji = `<span style="font-size:14px;line-height:1;margin-right:4px;">☀️</span>`;
                        else if (moneyColor === 'orange') ageEmoji = `<span style="font-size:14px;line-height:1;margin-right:4px;">⛅</span>`;
                        else if (moneyColor === 'red') ageEmoji = `<span style="font-size:14px;line-height:1;margin-right:4px;">❄️</span>`;
                    } else {
                        if (activeColor === 'green') ageEmoji = `<svg width="14" height="14" viewBox="0 0 24 24" style="margin-right:6px; flex-shrink:0;"><circle cx="12" cy="12" r="11" fill="#43A047"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 15 Q12 19 16 15" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>`;
                        else if (activeColor === 'yellow') ageEmoji = `<svg width="14" height="14" viewBox="0 0 24 24" style="margin-right:6px; flex-shrink:0;"><circle cx="12" cy="12" r="11" fill="#FDD835"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><line x1="8" y1="15" x2="16" y2="15" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>`;
                        else if (activeColor === 'orange') ageEmoji = `<svg width="14" height="14" viewBox="0 0 24 24" style="margin-right:6px; flex-shrink:0;"><circle cx="12" cy="12" r="11" fill="#FF9800"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>`;
                        else if (activeColor === 'red') ageEmoji = `<svg width="14" height="14" viewBox="0 0 24 24" style="margin-right:6px; flex-shrink:0;"><circle cx="12" cy="12" r="11" fill="#E53935"/><circle cx="8" cy="11" r="1.5" fill="#212121"/><circle cx="16" cy="11" r="1.5" fill="#212121"/><line x1="6" y1="8" x2="10" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><line x1="18" y1="8" x2="14" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>`;
                    }
                    
                    const ageText = typeof formatTrelloTime === 'function' ? formatTrelloTime(creationTimestamp, true, list.isClientHappiness || list.isMoneySmelling) : '0h';
                    ageBadge.innerHTML = `<span class="age-icon-lock" style="display:flex; align-items:center;">${ageEmoji}<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px;"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg></span> <span class="clock-text" style="font-weight:600; letter-spacing:0.5px; font-size:11px;">${ageText}</span>`;
                    ageBadge.title = "Total age of card since creation. Click to set status.";
                    
                    if(ageBadge) ageBadge.onclick = (e) => {
                        e.stopPropagation();
                        
                        const isMineOpen = ageBadge.dataset.pickerOpen === 'true';
                        
                        // Close any existing menus globally
                        document.querySelectorAll('.age-color-picker-active').forEach(el => el.remove());
                        document.querySelectorAll('.trello-age-clock').forEach(b => b.dataset.pickerOpen = 'false');
                        
                        // If my menu was already open, the above lines closed it, so we just stop here.
                        if (isMineOpen) return;
                        
                        ageBadge.dataset.pickerOpen = 'true';
                        
                        const rect = ageBadge.getBoundingClientRect();
                        
                        const picker = document.createElement('div');
                        // Use a blank class name so legacy CSS doesn't accidentally trigger opacity:0
                        picker.className = 'age-color-picker-active'; 
                        picker.style.cssText = `
                            position: fixed;
                            top: ${rect.bottom + 6}px;
                            left: ${rect.left}px;
                            background: #ffffff;
                            border: 1px solid rgba(0,0,0,0.1);
                            border-radius: 8px;
                            box-shadow: 0 4px 16px rgba(0,0,0,0.15);
                            padding: 6px;
                            display: flex;
                            gap: 6px;
                            z-index: 9999999;
                            opacity: 0;
                            pointer-events: none;
                            transform: translateY(-5px);
                            transition: all 0.15s cubic-bezier(0.175, 0.885, 0.32, 1.275);
                        `;
                        
                        const emjsForPicker = {
                            green: listIsMoney ? '<span style="font-size:22px;line-height:1;">🔥</span>' : '<svg width="22" height="22" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#43A047"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 15 Q12 19 16 15" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>',
                            yellow: listIsMoney ? '<span style="font-size:22px;line-height:1;">☀️</span>' : '<svg width="22" height="22" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#FDD835"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><line x1="8" y1="15" x2="16" y2="15" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>',
                            orange: listIsMoney ? '<span style="font-size:22px;line-height:1;">⛅</span>' : '<svg width="22" height="22" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#FF9800"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>',
                            red: listIsMoney ? '<span style="font-size:22px;line-height:1;">❄️</span>' : '<svg width="22" height="22" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#E53935"/><circle cx="8" cy="11" r="1.5" fill="#212121"/><circle cx="16" cy="11" r="1.5" fill="#212121"/><line x1="6" y1="8" x2="10" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><line x1="18" y1="8" x2="14" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>',
                            default: '<svg width="22" height="22" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#e9e9e9" stroke="#cbd5e1" stroke-width="2"/></svg>'
                        };

                        const colorsList = ['default', 'green', 'yellow', 'orange', 'red'];
                        colorsList.forEach(col => {
                            const dot = document.createElement('div');
                            dot.style.cssText = `
                                width: 24px; height: 24px; border-radius: 50%;
                                cursor: pointer; border: 2px solid transparent;
                                display: flex; align-items: center; justify-content: center;
                                transition: transform 0.1s;
                            `;
                            dot.innerHTML = emjsForPicker[col];
                            
                            dot.onmouseover = () => dot.style.transform = 'scale(1.15)';
                            dot.onmouseout = () => dot.style.transform = 'scale(1)';
                            
                            if(dot) dot.onclick = (ev) => {
                                ev.stopPropagation();
                                if (list.isClientHappiness) {
                                    if (!activeBoard.clientHappinessData) activeBoard.clientHappinessData = {};
                                    activeBoard.clientHappinessData[card.id] = col;
                                } else {
                                    activeBoard.cardColors[card.id] = col;
                                }
                                saveState();
                                
                                picker.style.opacity = '0';
                                picker.style.transform = 'translateY(-5px)';
                                picker.style.pointerEvents = 'none';
                                
                                // Surgically scan the DOM array right away for zero-latency feedback
                                updateAllTrackersSummaries(activeBoard);
                                
                                setTimeout(() => {
                                    picker.remove();
                                }, 160);
                                ageBadge.dataset.pickerOpen = 'false';
                                
                                // Instantly mutate the DOM element locally for zero-latency feedback
                                let popBgColor = 'rgba(9, 30, 66, 0.04)';
                                let popTxtColor = 'var(--text-color)';
                                let popBorderColor = 'rgba(9, 30, 66, 0.08)';
                                let popOpacity = '0.85';
                                
                                if (col === 'green') {
                                    popBgColor = 'rgba(34, 160, 107, 0.15)'; popTxtColor = '#1f845a'; popBorderColor = 'rgba(34, 160, 107, 0.3)'; popOpacity = '1';
                                } else if (col === 'yellow') {
                                    popBgColor = 'rgba(245, 205, 71, 0.2)'; popTxtColor = '#b38600'; popBorderColor = 'rgba(245, 205, 71, 0.4)'; popOpacity = '1';
                                } else if (col === 'orange') {
                                    popBgColor = 'rgba(255, 152, 0, 0.15)'; popTxtColor = '#e65100'; popBorderColor = 'rgba(255, 152, 0, 0.3)'; popOpacity = '1';
                                } else if (col === 'red') {
                                    popBgColor = 'rgba(201, 55, 44, 0.15)'; popTxtColor = '#c9372c'; popBorderColor = 'rgba(201, 55, 44, 0.3)'; popOpacity = '1';
                                }
                                
                                ageBadge.style.background = popBgColor;
                                ageBadge.style.color = popTxtColor;
                                ageBadge.style.border = `1px solid ${popBorderColor}`;
                                ageBadge.style.opacity = popOpacity;
                                
                                let newEmoji = '';
                                if (col === 'green') newEmoji = `<svg width="14" height="14" viewBox="0 0 24 24" style="margin-right:6px; flex-shrink:0;"><circle cx="12" cy="12" r="11" fill="#43A047"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 15 Q12 19 16 15" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>`;
                                if (col === 'yellow') newEmoji = `<svg width="14" height="14" viewBox="0 0 24 24" style="margin-right:6px; flex-shrink:0;"><circle cx="12" cy="12" r="11" fill="#FDD835"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><line x1="8" y1="15" x2="16" y2="15" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>`;
                                if (col === 'orange') newEmoji = `<svg width="14" height="14" viewBox="0 0 24 24" style="margin-right:6px; flex-shrink:0;"><circle cx="12" cy="12" r="11" fill="#FF9800"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>`;
                                if (col === 'red') newEmoji = `<svg width="14" height="14" viewBox="0 0 24 24" style="margin-right:6px; flex-shrink:0;"><circle cx="12" cy="12" r="11" fill="#E53935"/><circle cx="8" cy="11" r="1.5" fill="#212121"/><circle cx="16" cy="11" r="1.5" fill="#212121"/><line x1="6" y1="8" x2="10" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><line x1="18" y1="8" x2="14" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>`;
                                
                                const innerSpan = ageBadge.querySelector('.age-icon-lock');
                                if (innerSpan) {
                                    innerSpan.innerHTML = `${newEmoji}<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="margin-right:4px;"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>`;
                                }
                            };
                            picker.appendChild(dot);
                        });
                        
                        if (list.isClientHappiness || list.isMoneySmelling || (!card.isTrello && !card.pipedriveData)) {
                            const ageDivider = document.createElement('div');
                            ageDivider.style.width = '1px';
                            ageDivider.style.background = '#e1e3e8';
                            ageDivider.style.margin = '0 2px';
                            picker.appendChild(ageDivider);
                            
                            const manualMoInput = document.createElement('input');
                            manualMoInput.type = 'number';
                            manualMoInput.min = '0';
                            manualMoInput.placeholder = 'mo';
                            manualMoInput.title = 'Months (press Enter to save)';
                            manualMoInput.style.cssText = 'width: 38px; font-size: 11px; padding: 2px 4px; border: 1px solid #dfe1e6; border-radius: 3px; outline: none; margin-left: 2px; text-align: center; color: #172b4d;';
                            
                            const manualDayInput = document.createElement('input');
                            manualDayInput.type = 'number';
                            manualDayInput.min = '0';
                            manualDayInput.placeholder = 'd';
                            manualDayInput.title = 'Days (press Enter to save)';
                            manualDayInput.style.cssText = 'width: 34px; font-size: 11px; padding: 2px 4px; border: 1px solid #dfe1e6; border-radius: 3px; outline: none; margin-left: 2px; text-align: center; color: #172b4d;';
                            
                            const currentDays = Math.floor((Date.now() - creationTimestamp) / 86400000);
                            if (currentDays >= 0) {
                                manualMoInput.value = Math.floor(currentDays / 30);
                                manualDayInput.value = currentDays % 30;
                            }
                            
                            const handleEnter = (e) => {
                                if (e.key === 'Enter') {
                                    e.stopPropagation();
                                    const mo = parseInt(manualMoInput.value, 10) || 0;
                                    const d = parseInt(manualDayInput.value, 10) || 0;
                                    if (mo >= 0 && d >= 0) {
                                        const totDays = (mo * 30) + d;
                                        card.customCreationTimestamp = Date.now() - (totDays * 86400000);
                                        saveState();
                                        document.querySelectorAll('.age-color-picker-active').forEach(el => el.remove());
                                        render();
                                    }
                                }
                            };
                            
                            if(manualMoInput) manualMoInput.onclick = manualDayInput.onclick = (e) => e.stopPropagation();
                            manualMoInput.onkeydown = manualDayInput.onkeydown = handleEnter;
                            
                            picker.appendChild(manualMoInput);
                            picker.appendChild(manualDayInput);
                        }
                        
                        document.body.appendChild(picker);
                        
                        // Force a reflow then apply visible styles instantly to pop it in smoothly
                        void picker.offsetWidth;
                        picker.style.opacity = '1';
                        picker.style.pointerEvents = 'auto';
                        picker.style.transform = 'translateY(0)';
                        
                        const closePicker = (ev) => {
                            if (!picker.contains(ev.target)) {
                                picker.style.opacity = '0';
                                picker.style.transform = 'translateY(-5px)';
                                picker.style.pointerEvents = 'none';
                                setTimeout(() => picker.remove(), 150);
                                ageBadge.dataset.pickerOpen = 'false';
                                document.removeEventListener('click', closePicker);
                            }
                        };
                        setTimeout(() => document.addEventListener('click', closePicker), 10);
                    };
                    
                    if (list.trelloTasksListId && list.trelloTasks2ListId && (card.isTrelloTask || card.isTrelloTask2)) {
                        const moveTaskBtn = document.createElement('div');
                        moveTaskBtn.className = 'move-task-btn';
                        moveTaskBtn.style.display = 'flex';
                        moveTaskBtn.style.alignItems = 'center';
                        moveTaskBtn.style.justifyContent = 'center';
                        moveTaskBtn.style.marginLeft = '4px';
                        moveTaskBtn.style.padding = '4px';
                        moveTaskBtn.style.borderRadius = '6px';
                        moveTaskBtn.style.cursor = 'pointer';
                        moveTaskBtn.style.color = '#5e6c84';
                        moveTaskBtn.style.background = 'rgba(9, 30, 66, 0.04)';
                        moveTaskBtn.style.transition = 'all 0.2s';
                        moveTaskBtn.style.opacity = '0';
                        moveTaskBtn.style.pointerEvents = 'none';
                        
                        cardEl.addEventListener('mouseenter', () => {
                            moveTaskBtn.style.opacity = '1';
                            moveTaskBtn.style.pointerEvents = 'auto';
                        });
                        cardEl.addEventListener('mouseleave', () => {
                            moveTaskBtn.style.opacity = '0';
                            moveTaskBtn.style.pointerEvents = 'none';
                        });
                        
                        moveTaskBtn.onmouseenter = () => {
                            moveTaskBtn.style.background = 'rgba(9, 30, 66, 0.08)';
                            moveTaskBtn.style.color = '#172b4d';
                        };
                        moveTaskBtn.onmouseleave = () => {
                            moveTaskBtn.style.background = 'rgba(9, 30, 66, 0.04)';
                            moveTaskBtn.style.color = '#5e6c84';
                        };

                        if (card.isTrelloTask) {
                            moveTaskBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="13 17 18 12 13 7"></polyline><polyline points="6 17 11 12 6 7"></polyline></svg>';
                            moveTaskBtn.title = 'Move to Tasks 2';
                            moveTaskBtn.onclick = async (e) => {
                                e.stopPropagation();
                                card.isTrelloTask = false;
                                card.isTrelloTask2 = true;
                                saveState();
                                render();
                                try {
                                    const trKey = localStorage.getItem('trelloKey');
                                    const trToken = localStorage.getItem('trelloToken');
                                    await fetch(`https://api.trello.com/1/cards/${card.id}?idList=${list.trelloTasks2ListId}&key=${trKey}&token=${trToken}`, { method: 'PUT' });
                                } catch (err) {
                                    console.error('Failed to move task to Tasks 2', err);
                                    if (typeof showToast === 'function') showToast('Failed to move task in Trello');
                                }
                            };
                        } else {
                            moveTaskBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="11 17 6 12 11 7"></polyline><polyline points="18 17 13 12 18 7"></polyline></svg>';
                            moveTaskBtn.title = 'Move to Tasks 1';
                            moveTaskBtn.onclick = async (e) => {
                                e.stopPropagation();
                                card.isTrelloTask2 = false;
                                card.isTrelloTask = true;
                                saveState();
                                render();
                                try {
                                    const trKey = localStorage.getItem('trelloKey');
                                    const trToken = localStorage.getItem('trelloToken');
                                    await fetch(`https://api.trello.com/1/cards/${card.id}?idList=${list.trelloTasksListId}&key=${trKey}&token=${trToken}`, { method: 'PUT' });
                                } catch (err) {
                                    console.error('Failed to move task to Tasks 1', err);
                                    if (typeof showToast === 'function') showToast('Failed to move task in Trello');
                                }
                            };
                        }
                        rightBadgeGroup.appendChild(moveTaskBtn);
                    }
                    
                    rightBadgeGroup.appendChild(ageBadge);

                    if (list.isClientHappiness || list.isMoneySmelling) {
                        const happinessWrap = document.createElement('div');
                        happinessWrap.style.display = 'flex';
                        happinessWrap.style.gap = '4px';
                        happinessWrap.style.marginLeft = '4px';
                        
                        const states = [
                            { val: 'green', svg: '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#43A047"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 15 Q12 19 16 15" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>', bg: 'rgba(34, 160, 107, 0.15)' },
                            { val: 'yellow', svg: '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#FDD835"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><line x1="8" y1="15" x2="16" y2="15" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>', bg: 'rgba(245, 205, 71, 0.2)' },
                            { val: 'orange', svg: '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#FF9800"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>', bg: 'rgba(255, 152, 0, 0.15)' },
                            { val: 'red', svg: '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#E53935"/><circle cx="8" cy="11" r="1.5" fill="#212121"/><circle cx="16" cy="11" r="1.5" fill="#212121"/><line x1="6" y1="8" x2="10" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><line x1="18" y1="8" x2="14" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>', bg: 'rgba(201, 55, 44, 0.15)' }
                        ];
                        
                        const currentHappiness = activeBoard.clientHappinessData?.[card.id] || 'default';
                        
                        states.forEach(st => {
                            const btn = document.createElement('div');
                            btn.innerHTML = st.svg;
                            btn.style.width = '24px';
                            btn.style.height = '24px';
                            btn.style.display = 'flex';
                            btn.style.alignItems = 'center';
                            btn.style.justifyContent = 'center';
                            btn.style.borderRadius = '6px';
                            btn.style.cursor = 'pointer';
                            btn.style.transition = 'all 0.15s ease';
                            
                            if (currentHappiness === st.val) {
                                btn.style.background = st.bg;
                                btn.style.opacity = '1';
                                btn.style.transform = 'scale(1.1)';
                            } else {
                                btn.style.background = 'transparent';
                                btn.style.opacity = currentHappiness === 'default' ? '0.6' : '0.3';
                            }
                            
                            btn.onmouseenter = () => btn.style.transform = 'scale(1.1)';
                            btn.onmouseleave = () => btn.style.transform = currentHappiness === st.val ? 'scale(1.1)' : 'scale(1)';
                            
                            if(btn) btn.onclick = (e) => {
                                e.stopPropagation();
                                if (!activeBoard.clientHappinessData) activeBoard.clientHappinessData = {};
                                
                                if (activeBoard.clientHappinessData[card.id] === st.val) {
                                    activeBoard.clientHappinessData[card.id] = 'default';
                                } else {
                                    activeBoard.clientHappinessData[card.id] = st.val;
                                }
                                saveState();
                                render();
                            };
                            
                            happinessWrap.appendChild(btn);
                        });
                        
                        rightBadgeGroup.appendChild(happinessWrap);
                    }
                }
                
                if (rightBadgeGroup.hasChildNodes()) {
                    badgeWrap.appendChild(rightBadgeGroup);
                }
                
                if (globalValWrap) {
                    badgeWrap.insertBefore(globalValWrap, badgeWrap.firstChild);
                }
                
                cardEl.appendChild(badgeWrap);
            } else if (globalValWrap) {
                const tempBadgeWrap = document.createElement('div');
                tempBadgeWrap.className = 'badges card-badges';
                tempBadgeWrap.style.display = 'flex';
                tempBadgeWrap.style.alignItems = 'center';
                tempBadgeWrap.style.marginTop = '8px';
                
                tempBadgeWrap.appendChild(globalValWrap);
                
                cardEl.appendChild(tempBadgeWrap);
            }

            if ((list.isClientHappiness || list.isMoneySmelling) && card.services && card.services.length > 0) {
                const svcsWrap = document.createElement('div');
                svcsWrap.style.marginTop = '6px';
                svcsWrap.style.display = 'flex';
                svcsWrap.style.flexWrap = 'wrap';
                svcsWrap.style.gap = '6px';
                
                const emojiMap = {
                    'Store': { icon: '🛍️' },
                    'Paid Ads': { icon: '🚀' },
                    'Social Media': { icon: '📱' },
                    'SEO': { icon: '🔎' },
                    'WA API': { icon: '💬' },
                    'Website monitoring': { icon: '⚡' },
                    'Marketplaces': { icon: '🛒' }
                };
                
                card.services.forEach(svc => {
                    const mapped = emojiMap[svc] || { icon: '🔧' };
                    
                    const pillEl = document.createElement('div');
                    pillEl.style.display = 'flex';
                    pillEl.style.alignItems = 'center';
                    pillEl.style.gap = '4px';
                    pillEl.style.background = 'rgba(9, 30, 66, 0.04)';
                    pillEl.style.border = '1px solid rgba(9, 30, 66, 0.08)';
                    pillEl.style.borderRadius = '3px';
                    pillEl.style.padding = '2px 5px';
                    pillEl.style.fontSize = '11.5px';
                    pillEl.style.fontWeight = '500';
                    pillEl.style.color = 'var(--text-color)';
                    pillEl.title = svc;
                    
                    const animSpan = document.createElement('span');
                    animSpan.innerHTML = mapped.icon;
                    
                    const txtSpan = document.createElement('span');
                    txtSpan.textContent = svc;
                    
                    pillEl.appendChild(animSpan);
                    pillEl.appendChild(txtSpan);
                    svcsWrap.appendChild(pillEl);
                });
                
                cardEl.appendChild(svcsWrap);
            }

            const isRedMS = list.isMoneySmelling && activeBoard.cardColors && activeBoard.cardColors[card.id] === 'red';
            const isRedCH = list.isClientHappiness && activeBoard.clientHappinessData && activeBoard.clientHappinessData[card.id] === 'red';

            if (isRedMS || isRedCH) {
                const reasonWrap = document.createElement('div');
                reasonWrap.style.marginTop = '6px';
                
                const reasonInput = document.createElement('textarea');
                reasonInput.placeholder = 'Reason for being angry...';
                reasonInput.value = card.angryReason || '';
                reasonInput.dir = 'auto';
                reasonInput.style.cssText = 'width: 100%; font-size: 11.5px; padding: 6px; border: 1px solid #ffcccc; border-radius: 4px; outline: none; background: #fff5f5; color: #c9372c; resize: none; min-height: 28px; box-sizing: border-box; font-family: inherit; line-height: 1.4; overflow: hidden;';
                
                if(reasonInput) reasonInput.onclick = (e) => e.stopPropagation();
                
                const autoResize = () => {
                    reasonInput.style.height = 'auto';
                    reasonInput.style.height = Math.min(reasonInput.scrollHeight, 100) + 'px';
                };
                
                reasonInput.oninput = autoResize;
                setTimeout(autoResize, 0);
                
                const saveReason = () => {
                    const val = reasonInput.value.trim();
                    if (val !== (card.angryReason || '')) {
                        card.angryReason = val;
                        saveState();
                    }
                };
                
                reasonInput.onblur = saveReason;
                reasonInput.onkeydown = (e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        reasonInput.blur();
                    }
                };
                
                reasonWrap.appendChild(reasonInput);
                cardEl.appendChild(reasonWrap);
            }

            if (list.isNewClients) {
                const addedDateWrap = document.createElement('div');
                addedDateWrap.style.marginTop = '8px';
                addedDateWrap.style.paddingTop = '8px';
                addedDateWrap.style.borderTop = '1px solid rgba(9, 30, 66, 0.06)';
                addedDateWrap.style.fontSize = '11px';
                addedDateWrap.style.color = '#7A869A';
                addedDateWrap.style.textAlign = 'right';
                addedDateWrap.style.fontWeight = '500';
                addedDateWrap.style.display = 'flex';
                addedDateWrap.style.justifyContent = 'flex-end';
                addedDateWrap.style.alignItems = 'center';
                addedDateWrap.style.gap = '4px';
                
                const d = new Date(creationTimestamp && creationTimestamp > 1000000000000 ? creationTimestamp : Date.now());
                const formattedDate = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
                const formattedTime = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
                
                addedDateWrap.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg> <span>Added on ${formattedDate} at ${formattedTime}</span>`;
                cardEl.appendChild(addedDateWrap);
            }

            if (card.isPinned) {
                pinnedListEl.appendChild(cardEl);
            } else {
                cardListEl.appendChild(cardEl);
            }
        });
        
        listContainer.appendChild(cardListEl);

        let scrollRAF = null;
        let lastScrollY = 0;
        if(listContainer) listContainer.addEventListener('dragover', (e) => {
            const rect = listContainer.getBoundingClientRect();
            let dist = 0;
            if (e.clientY < rect.top + 100) dist = -15;
            else if (e.clientY > rect.bottom - 100) dist = 15;
            
            if (dist !== 0) {
                lastScrollY = dist;
                if (!scrollRAF) {
                    const doScroll = () => {
                        if (lastScrollY !== 0) {
                            cardListEl.scrollTop += lastScrollY;
                            scrollRAF = requestAnimationFrame(doScroll);
                        } else {
                            scrollRAF = null;
                        }
                    };
                    scrollRAF = requestAnimationFrame(doScroll);
                }
            } else {
                lastScrollY = 0;
            }
        });
        if(listContainer) listContainer.addEventListener('dragleave', () => lastScrollY = 0);
        if(listContainer) listContainer.addEventListener('drop', () => lastScrollY = 0);

        const addBtn = document.createElement('button');
        addBtn.className = 'add-card-btn managing-add-btn';
        
        let ctaText = 'Add a card';
        if (list.pipedriveStageId) ctaText = 'Add a deal';
        if (list.trelloTasksListId || list.trelloTasks2ListId) ctaText = 'Add a task';
        
        if (list.trelloListId) addBtn.style.display = 'none';
        
        addBtn.innerHTML = `
            <div style="display:flex; align-items:center; gap:8px;">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                <span>${ctaText}</span>
            </div>
        `;
        
        if(addBtn) addBtn.onclick = () => {
            newCardTitle.value = '';
            activeTargetListId = list.id;
            
            const addCardTimerSection = document.getElementById('addCardTimerSection');
            if (addCardTimerSection) addCardTimerSection.style.display = 'none';
            const addCardPasswordGroup = document.getElementById('addCardPasswordGroup');
            if (addCardPasswordGroup) addCardPasswordGroup.style.display = 'none';
            
            const isTrelloTask = !!list.trelloTasksListId || !!list.trelloTasks2ListId;
            const isPipedrive = !!list.pipedriveStageId;
            const isMoneySmelling = !!list.isMoneySmelling;
            
            document.querySelector('#addCardModal h3').textContent = (isPipedrive || isMoneySmelling) ? 'Add New Deal' : (isTrelloTask ? 'Add New Trello Task' : 'Add New Card');
            const mainLabel = document.querySelector('#addCardModal label#mainTitleLabel');
            if (mainLabel) mainLabel.textContent = (isPipedrive || isMoneySmelling) ? 'Deal Title' : (isTrelloTask ? 'Task Title' : 'Card Title');
            else document.querySelector('#addCardModal label').textContent = (isPipedrive || isMoneySmelling) ? 'Deal Title' : (isTrelloTask ? 'Task Title' : 'Card Title');
            document.getElementById('newCardTitle').placeholder = (isPipedrive || isMoneySmelling) ? 'e.g. Acme Corp Deal' : (isTrelloTask ? 'e.g. Write documentation...' : 'e.g. New Task or Item');
            document.getElementById('confirmAddBtn').textContent = (isPipedrive || isMoneySmelling) ? 'Add Deal' : (isTrelloTask ? 'Add Task' : 'Add Card');
            
            const pipedriveExtras = document.getElementById('pipedriveExtras');
            if (pipedriveExtras) {
                pipedriveExtras.style.display = (isPipedrive || isMoneySmelling) ? 'block' : 'none';
                if (isPipedrive || isMoneySmelling) {
                    const valInput = document.getElementById('newDealValue');
                    const waInput = document.getElementById('newDealWaLink');
                    const noteInput = document.getElementById('newDealNote');
                    if (valInput) valInput.value = '';
                    if (waInput) waInput.value = '';
                    if (noteInput) noteInput.value = '';
                }
            }

            addCardModal.classList.add('active');
            setTimeout(() => newCardTitle.focus(), 50);
        };
        footerRow = document.createElement('div');
        footerRow.className = 'list-footer-row';
        footerRow.style.display = 'flex';
        footerRow.style.alignItems = 'center';
        footerRow.style.gap = '8px';
        footerRow.style.padding = '0 8px 8px';
        
        listCheckBtn = document.createElement('div');
        listCheckBtn.style.cursor = 'pointer';
        listCheckBtn.style.display = 'flex';
        listCheckBtn.style.alignItems = 'center';
        listCheckBtn.style.justifyContent = 'center';
        listCheckBtn.style.width = '28px';
        listCheckBtn.style.height = '28px';
        listCheckBtn.style.marginLeft = '4px';
        listCheckBtn.style.borderRadius = '50%';
        listCheckBtn.style.transition = 'all 0.2s';
        listCheckBtn.style.flexShrink = '0';
        
        const updateCheckBtnVisuals = () => {
            if (activeBoard.listChecks && activeBoard.listChecks[list.id]) {
                listCheckBtn.style.background = '#20c997'; 
                listCheckBtn.style.boxShadow = '0 0 10px rgba(32, 201, 151, 0.4)';
                listCheckBtn.innerHTML = `
                    <svg width="28" height="28" viewBox="0 0 24 24">
                        <circle cx="12" cy="12" r="6" fill="none" stroke="#fff" stroke-width="2"/>
                        <path d="M9 12.5 L11 14.5 L15 9.5" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>
                `;
            } else {
                listCheckBtn.style.background = 'transparent';
                listCheckBtn.style.boxShadow = 'none';
                listCheckBtn.innerHTML = `
                    <svg width="28" height="28" viewBox="0 0 24 24">
                        <circle cx="12" cy="12" r="6" fill="none" stroke="#8c9bab" stroke-width="2"/>
                        <path d="M9 12.5 L11 14.5 L15 9.5" fill="none" stroke="#8c9bab" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>
                `;
            }
        };

        updateCheckBtnVisuals();

        listCheckBtn.onclick = (e) => {
            e.stopPropagation();
            if (!activeBoard.listChecks) activeBoard.listChecks = {};
            activeBoard.listChecks[list.id] = !activeBoard.listChecks[list.id];
            saveState();
            render();
        };

        addBtn.style.flexGrow = '1';
        addBtn.style.margin = '0'; 
        footerRow.appendChild(addBtn);
        
        if (activeBoard.listLinks && activeBoard.listLinks[list.id]) {
            const listLinkBtn = document.createElement('div');
            listLinkBtn.style.cursor = 'pointer';
            listLinkBtn.style.display = 'flex';
            listLinkBtn.style.alignItems = 'center';
            listLinkBtn.style.justifyContent = 'center';
            listLinkBtn.style.width = '28px';
            listLinkBtn.style.height = '28px';
            listLinkBtn.style.marginLeft = '4px';
            listLinkBtn.style.borderRadius = '50%';
            listLinkBtn.style.background = '#091e420f';
            listLinkBtn.style.color = '#5e6c84';
            listLinkBtn.style.transition = 'all 0.2s';
            listLinkBtn.style.flexShrink = '0';
            listLinkBtn.title = "Open External Link: " + activeBoard.listLinks[list.id];
            
            listLinkBtn.onmouseover = () => { listLinkBtn.style.background = '#091e4224'; };
            listLinkBtn.onmouseout = () => { listLinkBtn.style.background = '#091e420f'; };

            listLinkBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>`;
            
            listLinkBtn.onclick = (e) => {
                e.stopPropagation();
                const targetUrl = activeBoard.listLinks[list.id];
                const validUrl = targetUrl.startsWith('http://') || targetUrl.startsWith('https://') ? targetUrl : 'https://' + targetUrl;
                window.open(validUrl, '_blank');
            };
            
            footerRow.appendChild(listLinkBtn);
        }

        if (activeBoard.showListCheck && activeBoard.showListCheck[list.id]) {
            footerRow.appendChild(listCheckBtn);
        }

        if (list.isNewClients) {
            const listCalcBtn = document.createElement('div');
            listCalcBtn.style.cursor = 'pointer';
            listCalcBtn.style.display = 'flex';
            listCalcBtn.style.alignItems = 'center';
            listCalcBtn.style.justifyContent = 'center';
            listCalcBtn.style.width = '28px';
            listCalcBtn.style.height = '28px';
            listCalcBtn.style.marginLeft = '4px';
            listCalcBtn.style.borderRadius = '50%';
            listCalcBtn.style.background = '#091e420f';
            listCalcBtn.style.color = '#5e6c84';
            listCalcBtn.style.transition = 'all 0.2s';
            listCalcBtn.style.flexShrink = '0';
            listCalcBtn.title = "Calculate List Totals";
            
            listCalcBtn.onmouseover = () => { listCalcBtn.style.background = '#091e4224'; };
            listCalcBtn.onmouseout = () => { listCalcBtn.style.background = '#091e420f'; };

            listCalcBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2" ry="2"></rect><line x1="8" y1="6" x2="16" y2="6"></line><line x1="16" y1="14" x2="16" y2="14"></line><line x1="16" y1="18" x2="16" y2="18"></line><line x1="8" y1="10" x2="8" y2="10"></line><line x1="12" y1="10" x2="12" y2="10"></line><line x1="16" y1="10" x2="16" y2="10"></line><line x1="8" y1="14" x2="8" y2="14"></line><line x1="12" y1="14" x2="12" y2="14"></line><line x1="8" y1="18" x2="8" y2="18"></line><line x1="12" y1="18" x2="12" y2="18"></line></svg>`;
            
            listCalcBtn.onclick = (e) => {
                e.stopPropagation();
                
                const popupWrap = document.createElement('div');
                popupWrap.style.cssText = 'position:fixed; top:0; left:0; width:100vw; height:100vh; background:rgba(0,0,0,0.5); z-index:999999; display:flex; align-items:center; justify-content:center; backdrop-filter:blur(4px);';
                
                const popupBox = document.createElement('div');
                popupBox.style.cssText = 'background:#fff; border-radius:12px; padding:32px; box-shadow:0 10px 40px rgba(0,0,0,0.25); width:460px; text-align:center; transform:translateY(20px); opacity:0; transition:all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275); display:flex; flex-direction:column; gap:20px;';
                
                popupBox.innerHTML = `
                    <div style="width:56px; height:56px; border-radius:50%; background:#e3fcef; color:#00875a; display:flex; align-items:center; justify-content:center; margin:0 auto;">
                        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"></line><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path></svg>
                    </div>
                    <h3 style="margin:0; font-size:22px; color:#172b4d;">Total Payments</h3>
                    
                    <div style="display: flex; gap: 8px; justify-content: center; align-items: center; background:#f4f5f7; padding:12px; border-radius:8px;">
                        <input type="date" id="calcStartDate" style="padding:8px; border:1px solid #dfe1e6; border-radius:6px; font-size:14px; color:#172b4d; outline:none; width:140px; cursor:pointer;" onclick="this.showPicker && this.showPicker()">
                        <span style="font-size:14px; color:#5e6c84; font-weight:600;">to</span>
                        <input type="date" id="calcEndDate" style="padding:8px; border:1px solid #dfe1e6; border-radius:6px; font-size:14px; color:#172b4d; outline:none; width:140px; cursor:pointer;" onclick="this.showPicker && this.showPicker()">
                    </div>
                    
                    <div style="display:flex; gap:8px; justify-content:center; flex-wrap:wrap;">
                        <button id="btnLastMonth" style="padding:6px 12px; font-size:12px; background:#e4f0f6; color:#0052cc; border:none; border-radius:4px; cursor:pointer; font-weight:600;">Last Month</button>
                        <button id="btnThisMonth" style="padding:6px 12px; font-size:12px; background:#e4f0f6; color:#0052cc; border:none; border-radius:4px; cursor:pointer; font-weight:600;">This Month</button>
                        <button id="btnThisYear" style="padding:6px 12px; font-size:12px; background:#e4f0f6; color:#0052cc; border:none; border-radius:4px; cursor:pointer; font-weight:600;">This Year</button>
                        <button id="btnAllTime" style="padding:6px 12px; font-size:12px; background:#e4f0f6; color:#0052cc; border:none; border-radius:4px; cursor:pointer; font-weight:600;">All Time</button>
                    </div>
                    
                    <div style="display:flex; gap:12px; width:100%; margin:16px 0;">
                        <div style="flex:1; background:#f4f5f7; border-radius:8px; padding:16px 8px; display:flex; flex-direction:column; align-items:center; justify-content:center;">
                            <span style="font-size:12px; font-weight:700; color:#5e6c84; text-transform:uppercase; letter-spacing:0.5px; margin-bottom:4px;">Deals</span>
                            <span id="calcDealsText" style="font-size:24px; font-weight:900; color:#172b4d;">0</span>
                        </div>
                        <div style="flex:1.5; background:#e3fcef; border-radius:8px; padding:16px 8px; display:flex; flex-direction:column; align-items:center; justify-content:center;">
                            <span style="font-size:12px; font-weight:700; color:#006644; text-transform:uppercase; letter-spacing:0.5px; margin-bottom:4px;">Revenue</span>
                            <span id="calcTotalText" style="font-size:24px; font-weight:900; color:#00875a;">SAR 0</span>
                        </div>
                        <div id="calcDainWrapper" style="flex:1; background:#ffebe6; border-radius:8px; padding:16px 8px; display:flex; flex-direction:column; align-items:center; justify-content:center; cursor:pointer; transition:transform 0.1s, box-shadow 0.1s; display:none;" onmouseover="this.style.transform='scale(1.02)'; this.style.boxShadow='0 4px 8px rgba(222,53,11,0.2)'" onmouseout="this.style.transform='scale(1)'; this.style.boxShadow='none'">
                            <span style="font-size:12px; font-weight:700; color:#bf2600; text-transform:uppercase; letter-spacing:0.5px; margin-bottom:4px;">Debt</span>
                            <span id="calcDainText" style="font-size:18px; font-weight:900; color:#de350b;">SAR 0</span>
                        </div>
                    </div>
                    <button id="closeCalcModalBtn" style="width:100%; padding:12px; font-size:16px; background:#0052cc; color:#fff; border:none; border-radius:8px; font-weight:600; cursor:pointer; transition:background 0.2s;">Close</button>
                `;
                
                popupWrap.appendChild(popupBox);
                document.body.appendChild(popupWrap);
                
                const startDateInput = popupBox.querySelector('#calcStartDate');
                const endDateInput = popupBox.querySelector('#calcEndDate');
                const totalText = popupBox.querySelector('#calcTotalText');
                
                const btnLastMonth = popupBox.querySelector('#btnLastMonth');
                const btnThisMonth = popupBox.querySelector('#btnThisMonth');
                const btnThisYear = popupBox.querySelector('#btnThisYear');
                const btnAllTime = popupBox.querySelector('#btnAllTime');
                
                const now = new Date();
                
                const formatDate = (d) => {
                    const month = (d.getMonth() + 1).toString().padStart(2, '0');
                    const day = d.getDate().toString().padStart(2, '0');
                    return `${d.getFullYear()}-${month}-${day}`;
                };
                
                const setDates = (start, end) => {
                    startDateInput.value = formatDate(start);
                    endDateInput.value = formatDate(end);
                    updateSum();
                };
                
                btnLastMonth.onclick = () => {
                    setDates(new Date(now.getFullYear(), now.getMonth() - 1, 1), new Date(now.getFullYear(), now.getMonth(), 0));
                };
                
                btnThisMonth.onclick = () => {
                    setDates(new Date(now.getFullYear(), now.getMonth(), 1), new Date(now.getFullYear(), now.getMonth() + 1, 0));
                };
                
                btnThisYear.onclick = () => {
                    setDates(new Date(now.getFullYear(), 0, 1), new Date(now.getFullYear(), 11, 31));
                };
                
                btnAllTime.onclick = () => {
                    setDates(new Date(2000, 0, 1), new Date(2100, 11, 31));
                };
                
                startDateInput.value = formatDate(new Date(now.getFullYear(), now.getMonth(), 1));
                endDateInput.value = formatDate(new Date(now.getFullYear(), now.getMonth() + 1, 0));
                
                const updateSum = () => {
                    const startTs = new Date(startDateInput.value + 'T00:00:00').getTime();
                    const endTs = new Date(endDateInput.value + 'T23:59:59').getTime();
                    
                    let sum = 0;
                    let dainSum = 0;
                    let dainCards = [];
                    let dealsCount = 0;
                    if (list.cards) {
                        list.cards.forEach(c => {
                            let ts = c.customCreationTimestamp || c.creationTimestamp;
                            if (!ts && c.id && c.id.length >= 13) {
                                const match = String(c.id).replace('loc_', '').match(/^\d{13}/);
                                if (match) ts = parseInt(match[0], 10);
                            }
                            if (!ts || isNaN(ts) || ts < 1000000000000 || ts > 2500000000000) ts = Date.now();
                            
                            if (ts >= startTs && ts <= endTs) {
                                dealsCount++;
                                if (c.dealValue) sum += Number(c.dealValue);
                                else if (c.pipedriveData && c.pipedriveData.value) sum += Number(c.pipedriveData.value);
                                
                                if (c.dain) {
                                    dainSum += Number(c.dain);
                                    dainCards.push(c);
                                }
                            }
                        });
                    }
                    totalText.textContent = `SAR ${sum.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
                    const dealsText = popupBox.querySelector('#calcDealsText');
                    if (dealsText) dealsText.textContent = `${dealsCount}`;
                    const dainText = popupBox.querySelector('#calcDainText');
                    const dainWrapper = popupBox.querySelector('#calcDainWrapper');
                    if (dainSum > 0) {
                        dainText.textContent = `SAR ${dainSum.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
                        if (dainWrapper) {
                            dainWrapper.style.display = 'flex';
                            dainWrapper.onclick = () => {
                                openServiceCardsModal("Dain / Debt", "💸", dainCards);
                            };
                        }
                    } else {
                        if (dainWrapper) {
                            dainWrapper.style.display = 'none';
                            dainWrapper.onclick = null;
                        }
                    }
                };
                
                startDateInput.onchange = updateSum;
                endDateInput.onchange = updateSum;
                
                updateSum();
                
                setTimeout(() => {
                    popupBox.style.transform = 'translateY(0)';
                    popupBox.style.opacity = '1';
                }, 10);
                
                const closeBtn = popupBox.querySelector('#closeCalcModalBtn');
                closeBtn.onclick = () => {
                    popupBox.style.transform = 'translateY(-20px)';
                    popupBox.style.opacity = '0';
                    setTimeout(() => popupWrap.remove(), 300);
                };
            };
            
            footerRow.appendChild(listCalcBtn);
        }

        listContainer.appendChild(footerRow);

        const hasOutgoing = activeBoard.connections && activeBoard.connections.some(c => c.source === list.id);

        const __allHappinessTargets = (activeBoard.connections || [])
            .filter(c => c.source === list.id)
            .map(c => activeBoard.lists.find(l => l.id === c.target));
            
        const renderTrackerStats = (trackerType, checkFn, svgIcon, xferData) => {
            const targets = __allHappinessTargets.filter(l => l && checkFn(l));
            if (targets.length === 0) return;
            
            const counts = {};
            const colorCounts = { green: 0, yellow: 0, orange: 0, red: 0, default: 0 };
            let totalCards = 0;
            
            targets.forEach(happinessList => {
                if (happinessList.cards) {
                    totalCards += happinessList.cards.length;
                    happinessList.cards.forEach(c => {
                        const col = (activeBoard.clientHappinessData && activeBoard.clientHappinessData[c.id]) ? activeBoard.clientHappinessData[c.id] : 'default';
                        if (colorCounts[col] !== undefined) colorCounts[col]++;
                        
                        if (c.services && c.services.length > 0) {
                            c.services.forEach(svc => {
                                counts[svc] = (counts[svc] || 0) + 1;
                            });
                        }
                    });
                }
            });
            
            const emojiMap = {
                'Store': '🛍️',
                'Paid Ads': '🚀',
                'Social Media': '📱',
                'SEO': '🔎',
                'WA API': '💬',
                'Website monitoring': '⚡',
                'Marketplaces': '🛒'
            };
            
            let localTotalSummaryEl = null;
            
            if (totalCards > 0) {
                const totalSummaryEl = document.createElement('div');
                totalSummaryEl.className = 'client-happiness-total tracker-total-' + trackerType;
                totalSummaryEl.style.display = 'flex';
                totalSummaryEl.style.gap = '6px';
                totalSummaryEl.style.margin = '0px 20px 6px 20px';
                
                localTotalSummaryEl = totalSummaryEl;
                
                const totalPill = document.createElement('div');
                totalPill.style.display = 'flex';
                totalPill.style.alignItems = 'center';
                totalPill.style.gap = '4px';
                totalPill.style.background = 'rgba(9, 30, 66, 0.08)';
                totalPill.style.boxShadow = '0 1px 2px rgba(0,0,0,0.05)';
                totalPill.style.borderRadius = '6px';
                totalPill.style.padding = '4px 8px';
                totalPill.style.fontSize = '12px';
                totalPill.style.fontWeight = '700';
                totalPill.style.color = '#172b4d';
                totalPill.title = trackerType === 'clientHappiness' ? 'Total Clients Tracked' : 'Total Money Tracked';
                totalPill.style.cursor = 'pointer';
                
                const allTrackerCards = targets.flatMap(l => l.cards || []);
                const titleText = trackerType === 'clientHappiness' ? 'Total Clients Tracked' : 'Total Money Tracked';
                if(totalPill) totalPill.onclick = () => openServiceCardsModal(titleText, '👥', allTrackerCards);
                
                totalPill.innerHTML = `<span style="font-size:14px;">👥</span> <span>${totalCards}</span>`;
                totalSummaryEl.appendChild(totalPill);
                listContainer.insertBefore(totalSummaryEl, cardListEl);
            }

            const filterStates = [
                { val: 'green', svg: '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#43A047"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 15 Q12 19 16 15" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>', bg: 'rgba(34, 160, 107, 0.15)', textCol: '#22a06b' },
                { val: 'yellow', svg: '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#FDD835"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><line x1="8" y1="15" x2="16" y2="15" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>', bg: 'rgba(245, 205, 71, 0.2)', textCol: '#b07b00' },
                { val: 'orange', svg: '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#FF9800"/><circle cx="8" cy="10" r="1.5" fill="#212121"/><circle cx="16" cy="10" r="1.5" fill="#212121"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>', bg: 'rgba(255, 152, 0, 0.15)', textCol: '#d97706' },
                { val: 'red', svg: '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#E53935"/><circle cx="8" cy="11" r="1.5" fill="#212121"/><circle cx="16" cy="11" r="1.5" fill="#212121"/><line x1="6" y1="8" x2="10" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><line x1="18" y1="8" x2="14" y2="10" stroke="#212121" stroke-width="2" stroke-linecap="round"/><path d="M8 17 Q12 13 16 17" fill="none" stroke="#212121" stroke-width="2" stroke-linecap="round"/></svg>', bg: 'rgba(201, 55, 44, 0.15)', textCol: '#ae2e24' },
                { val: 'default', svg: '<svg width="14" height="14" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.5" fill="none" stroke="#8c9bab" stroke-width="2.5"/></svg>', bg: 'rgba(9, 30, 66, 0.08)', textCol: '#5e6c84' }
            ];

            const colorSummaryEl = document.createElement('div');
            colorSummaryEl.className = 'client-happiness-colors tracker-colors-' + trackerType;
            colorSummaryEl.style.display = 'flex';
            colorSummaryEl.style.flexWrap = 'wrap';
            colorSummaryEl.style.gap = '6px';
            colorSummaryEl.style.margin = '-4px 16px 2px 16px';
            colorSummaryEl.style.padding = '4px';

            let addedAnyColors = false;

            filterStates.forEach(st => {
                const count = colorCounts[st.val];
                if (count > 0) {
                    const pill = document.createElement('div');
                    pill.style.display = 'flex';
                    pill.style.alignItems = 'center';
                    pill.style.justifyContent = 'center';
                    pill.style.height = '24px';
                    pill.style.padding = '0 8px 0 6px';
                    pill.style.background = st.bg;
                    pill.style.borderRadius = '6px';
                    pill.style.cursor = 'pointer';
                    pill.style.transition = 'all 0.15s ease';
                    pill.style.position = 'relative';
                    pill.style.boxSizing = 'border-box';
                    
                    const currentFilter = activeBoard.happinessFilters ? activeBoard.happinessFilters[trackerType] : null;
                    if (currentFilter === st.val) {
                        pill.style.transform = 'scale(1.1)';
                        pill.style.boxShadow = '0 0 0 1px ' + st.textCol;
                        pill.style.opacity = '1';
                        pill.style.zIndex = '10';
                    } else {
                        pill.style.boxShadow = 'none';
                        pill.style.opacity = currentFilter ? '0.4' : '1';
                        pill.style.zIndex = '1';
                    }
                    
                    pill.onmouseenter = () => { if (currentFilter !== st.val) { pill.style.transform = 'scale(1.05)'; pill.style.zIndex = '5'; } pill.style.opacity = '1'; };
                    pill.onmouseleave = () => { if (currentFilter !== st.val) { pill.style.transform = 'scale(1)'; pill.style.opacity = currentFilter ? '0.4' : '1'; pill.style.zIndex = '1'; } };
                    
                    if(pill) pill.onclick = (e) => {
                        e.stopPropagation();
                        activeBoard.happinessFilters = activeBoard.happinessFilters || {};
                        activeBoard.happinessFilters[trackerType] = activeBoard.happinessFilters[trackerType] === st.val ? null : st.val;
                        saveState();
                        
                        const cl = pill.closest('.kanban-list').querySelector('.card-list');
                        if (cl) {
                            cl.style.transition = 'opacity 0.15s ease, transform 0.15s ease';
                            cl.style.opacity = '0';
                            cl.style.transform = 'translateY(10px)';
                            setTimeout(() => { window.isFilterFadingIn = true; render(); }, 150);
                        } else {
                            window.isFilterFadingIn = true;
                            render();
                        }
                    };
                    
                    pill.innerHTML = `${st.svg} <span style="font-weight:700; font-size:14px; margin-left:4px; margin-bottom:-1px; color:${st.textCol};">${count}</span>`;
                    
                    colorSummaryEl.appendChild(pill);
                    addedAnyColors = true;
                }
            });

            if (activeBoard.isolateCardId) {
                const exitBtn = document.createElement('div');
                exitBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
                exitBtn.style.width = '24px';
                exitBtn.style.height = '24px';
                exitBtn.style.background = 'rgba(9, 30, 66, 0.08)';
                exitBtn.style.color = '#5e6c84';
                exitBtn.style.borderRadius = '6px';
                exitBtn.style.display = 'flex';
                exitBtn.style.alignItems = 'center';
                exitBtn.style.justifyContent = 'center';
                exitBtn.style.cursor = 'pointer';
                exitBtn.style.marginLeft = 'auto'; 
                exitBtn.style.transition = 'all 0.15s ease';
                
                exitBtn.onmouseenter = () => { exitBtn.style.background = 'rgba(9, 30, 66, 0.15)'; exitBtn.style.color = '#172b4d'; };
                exitBtn.onmouseleave = () => { exitBtn.style.background = 'rgba(9, 30, 66, 0.08)'; exitBtn.style.color = '#5e6c84'; };
                
                if(exitBtn) exitBtn.onclick = (e) => {
                    e.stopPropagation();
                    activeBoard.isolateCardId = null;
                    saveState();
                    render();
                };
                
                colorSummaryEl.appendChild(exitBtn);
                addedAnyColors = true;
            }

            if (addedAnyColors) {
                const labelWrap = document.createElement('div');
                labelWrap.style.margin = '10px 20px 4px 20px'; // Add slight top margin to separate blocks visually
                
                const labelPill = document.createElement('div');
                labelPill.style.display = 'inline-flex';
                labelPill.style.alignItems = 'center';
                labelPill.style.justifyContent = 'center';
                labelPill.style.width = '24px';
                labelPill.style.height = '24px';
                labelPill.style.background = 'transparent';
                labelPill.style.borderRadius = '6px';
                labelPill.style.fontSize = '14px';
                labelPill.title = `Drag to transfer ${trackerType} tracking`;
                labelPill.draggable = true;
                labelPill.style.cursor = 'default';
                labelPill.onmousedown = () => labelPill.style.cursor = 'grabbing';
                labelPill.onmouseup = () => labelPill.style.cursor = 'default';
                labelPill.onmouseleave = () => labelPill.style.cursor = 'default';
                labelPill.ondragstart = (e) => {
                    e.dataTransfer.setData(xferData, list.id);
                    e.dataTransfer.effectAllowed = 'move';
                };
                labelPill.innerHTML = svgIcon;
                
                labelWrap.appendChild(labelPill);
                
                if (localTotalSummaryEl) {
                    listContainer.insertBefore(labelWrap, localTotalSummaryEl);
                } else {
                    listContainer.insertBefore(labelWrap, cardListEl);
                }
                listContainer.insertBefore(colorSummaryEl, cardListEl);
            }

            let hasAnyServices = false;
            Object.keys(counts).forEach(svc => {
                if (counts[svc] > 0) hasAnyServices = true;
            });
            
            if (hasAnyServices) {
                const serviceSummaryEl = document.createElement('div');
                serviceSummaryEl.className = 'client-happiness-services tracker-services-' + trackerType;
                serviceSummaryEl.style.display = 'flex';
                serviceSummaryEl.style.flexWrap = 'wrap';
                serviceSummaryEl.style.gap = '6px';
                serviceSummaryEl.style.margin = '-4px 16px 6px 16px';
                serviceSummaryEl.style.padding = '4px';
                
                Object.keys(counts).forEach(svc => {
                    if (counts[svc] > 0) {
                        const pill = document.createElement('div');
                        pill.style.display = 'flex';
                        pill.style.alignItems = 'center';
                        pill.style.gap = '4px';
                        pill.style.borderRadius = '6px';
                        pill.style.padding = '4px 8px';
                        pill.style.fontSize = '12px';
                        pill.style.fontWeight = '600';
                        pill.style.color = '#5E6C84';
                        pill.title = `${svc} Active: ${counts[svc]}`;
                        pill.style.cursor = 'pointer';
                        pill.style.transition = 'all 0.15s ease';
                        
                        const curSvcFilter = activeBoard.serviceFilters ? activeBoard.serviceFilters[trackerType] : null;
                        if (curSvcFilter === svc) {
                            pill.style.transform = 'scale(1.1)';
                            pill.style.background = 'rgba(9, 30, 66, 0.15)';
                            pill.style.border = '1px solid rgba(9, 30, 66, 0.5)';
                            pill.style.opacity = '1';
                        } else {
                            pill.style.transform = 'scale(1)';
                            pill.style.background = 'rgba(9, 30, 66, 0.04)';
                            pill.style.border = '1px solid transparent';
                            pill.style.opacity = curSvcFilter ? '0.4' : '1';
                        }
                        
                        pill.onmouseenter = () => { if (curSvcFilter !== svc) { pill.style.transform = 'scale(1.05)'; } pill.style.opacity = '1'; };
                        pill.onmouseleave = () => { if (curSvcFilter !== svc) { pill.style.transform = 'scale(1)'; pill.style.opacity = curSvcFilter ? '0.4' : '1'; } };
                        
                        if(pill) pill.onclick = (e) => {
                            e.stopPropagation();
                            activeBoard.serviceFilters = activeBoard.serviceFilters || {};
                            activeBoard.serviceFilters[trackerType] = activeBoard.serviceFilters[trackerType] === svc ? null : svc;
                            saveState();
                            
                            const cl = pill.closest('.kanban-list').querySelector('.card-list');
                            if (cl) {
                                cl.style.transition = 'opacity 0.15s ease, transform 0.15s ease';
                                cl.style.opacity = '0';
                                cl.style.transform = 'translateY(10px)';
                                setTimeout(() => { window.isFilterFadingIn = true; render(); }, 150);
                            } else {
                                window.isFilterFadingIn = true;
                                render();
                            }
                        };
                        
                        pill.innerHTML = `<span style="font-size:14px;">${emojiMap[svc] || '🔧'}</span> <span style="margin-left:4px; font-weight:500; font-size:11px;">${svc}</span> <span style="margin-left:6px; font-weight:700; opacity:0.8;">${counts[svc]}</span>`;
                        serviceSummaryEl.appendChild(pill);
                    }
                });
                
                listContainer.insertBefore(serviceSummaryEl, cardListEl);
            }
        };

        const staticSvgCH = `<svg data-tracker-type="clientHappiness" width="22" height="22" viewBox="0 0 24 24" style="filter: drop-shadow(0 2px 4px rgba(0,0,0,0.4)); margin-top:2px;">
            <circle cx="12" cy="12" r="10" fill="#FFCA28" stroke="#F57F17" stroke-width="1.5"></circle>
            <circle cx="8.5" cy="9" r="1.5" fill="#4E342E"></circle>
            <circle cx="15.5" cy="9" r="1.5" fill="#4E342E"></circle>
            <path d="M7 13.5 Q12 18.5 17 13.5" fill="none" stroke="#4E342E" stroke-width="2" stroke-linecap="round"></path>
        </svg>`;

        const staticSvgMS = `<svg data-tracker-type="moneySmelling" width="22" height="22" viewBox="0 0 24 24" style="filter: drop-shadow(0 2px 4px rgba(0,0,0,0.4)); margin-top:2px;">
            <circle cx="12" cy="12" r="10" fill="#2E7D32" stroke="#1B5E20" stroke-width="1.5"/>
            <g transform="translate(2.4, 2.4) scale(0.8)">
                <path d="M11.8 10.9c-2.27-.59-3-1.2-3-2.15 0-1.09 1.01-1.85 2.7-1.85 1.78 0 2.44.85 2.5 2.1h2.21c-.07-1.72-1.12-3.3-3.21-3.81V3h-3v2.16c-1.94.42-3.5 1.68-3.5 3.61 0 2.31 1.91 3.46 4.7 4.13 2.5.6 3 1.48 3 2.41 0 .69-.49 1.79-2.7 1.79-2.06 0-2.87-.92-2.98-2.1h-2.2c.12 2.19 1.76 3.42 3.68 3.83V21h3v-2.15c1.95-.37 3.5-1.5 3.5-3.55 0-2.84-2.43-3.81-4.7-4.4z" fill="#FFFFFF"/>
            </g>
        </svg>`;

        renderTrackerStats('moneySmelling', l => l.isMoneySmelling, staticSvgMS, 'application/x-transfer-ms');
        renderTrackerStats('clientHappiness', l => l.isClientHappiness, staticSvgCH, 'application/x-transfer-ch');

        const isAdsTrackerNode = list.trackerType === 'ads' || list.trackerType === 'ads2';
        const isTrelloTrackerNode = (list.trelloListId || list.trelloBoardId || ( (list.trelloTasksListId || list.trelloTasks2ListId) && (!list.title || list.title.toLowerCase() !== 'me') )) && list.trackerType !== 'ads' && list.trackerType !== 'ads2' && !list.isClientHappiness && !list.isMoneySmelling;

        if (hasOutgoing || isAdsTrackerNode || isTrelloTrackerNode) {
            const summaryEl = document.createElement('div');
            summaryEl.className = 'downstream-trackers-summary';
            summaryEl.style.display = 'flex';
            summaryEl.style.width = 'fit-content';
            summaryEl.style.alignSelf = 'flex-start';
            summaryEl.style.flexShrink = '0';
            summaryEl.style.margin = '16px 20px 10px 20px';
            
            listContainer.insertBefore(summaryEl, cardListEl);
        }

        const hideCardsBtn = document.createElement('button');
        hideCardsBtn.className = 'add-card-btn';
        hideCardsBtn.style.margin = '4px 12px 0 12px';
        hideCardsBtn.style.width = 'calc(100% - 24px)';
        hideCardsBtn.style.display = 'flex';
        hideCardsBtn.style.justifyContent = 'flex-start';
        hideCardsBtn.style.alignItems = 'center';
        hideCardsBtn.style.backgroundColor = 'transparent';
        hideCardsBtn.style.color = '#5e6c84';
        hideCardsBtn.style.fontWeight = '500';
        hideCardsBtn.style.fontSize = '14px';
        hideCardsBtn.style.padding = '8px 10px';
        hideCardsBtn.style.borderRadius = '8px';
        hideCardsBtn.style.transition = 'background-color 0.2s ease, color 0.2s ease';
        hideCardsBtn.onmouseover = () => { hideCardsBtn.style.backgroundColor = '#091e4214'; hideCardsBtn.style.color = '#172b4d'; };
        hideCardsBtn.onmouseout = () => { hideCardsBtn.style.backgroundColor = 'transparent'; hideCardsBtn.style.color = '#5e6c84'; };

        hideCardsBtn.innerHTML = list.collapsed 
            ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="margin-right:6px;"><path d="M6 9l6 6 6-6"></path></svg> Show Cards (${list.cards.length})` 
            : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="margin-right:6px;"><path d="M18 15l-6-6-6 6"></path></svg> Hide Cards (${list.cards.length})`;

        if(hideCardsBtn) hideCardsBtn.onclick = (e) => {
            e.stopPropagation();
            list.collapsed = !list.collapsed;
            saveState();
            
            if (list.collapsed) listContainer.classList.add('list-collapsed');
            else listContainer.classList.remove('list-collapsed');

            hideCardsBtn.innerHTML = list.collapsed 
                ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="margin-right:6px;"><path d="M6 9l6 6 6-6"></path></svg> Show Cards (${list.cards.length})` 
                : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="margin-right:6px;"><path d="M18 15l-6-6-6 6"></path></svg> Hide Cards (${list.cards.length})`;

            const start = performance.now();
            const animateConnections = (time) => {
                if (typeof updateConnections === 'function') updateConnections();
                if (time - start < 450) requestAnimationFrame(animateConnections);
            };
            requestAnimationFrame(animateConnections);
        };

        if (list.cards.length > 0 && !list.trelloTasksListId && !list.trelloTasks2ListId && list.trackerType !== 'ads' && list.trackerType !== 'ads2' && !list.pipedriveStageId) {
            listContainer.insertBefore(hideCardsBtn, cardListEl);
        }
        
        if (typeof trelloTasksBtnsContainer !== 'undefined' && trelloTasksBtnsContainer) {
            listContainer.insertBefore(trelloTasksBtnsContainer, cardListEl);
        }

        // Strictly ensure pinned cards render natively BELOW all emoji badges and summary elements
        if (pinnedListEl.hasChildNodes()) {
            listContainer.insertBefore(pinnedListEl, cardListEl);
        }

        // --- Trackpad Hardware Acceleration Bypass with Smooth Physics ---
        // By manually intercepting hardware wheel deltas and wrapping them in a high-fidelity 
        // physics interpolation loop (Lerp), we mathematically simulate native MacOS momentum 
        // elasticity directly within the Javascript thread.
        const hardwareScrollBypass = (e) => {
            if (!e.ctrlKey && !e.metaKey) {
                const target = e.currentTarget;
                if (target.scrollHeight > target.clientHeight) {
                    e.stopPropagation();
                    e.preventDefault();
                    
                    if (target.targetScrollTop === undefined) {
                        target.targetScrollTop = target.scrollTop;
                    }
                    
                    // Accumulate target destination based on hardware output
                    target.targetScrollTop += e.deltaY;
                    
                    // Strictly clamp the destination matrix to physical DOM boundaries
                    const maxScroll = target.scrollHeight - target.clientHeight;
                    target.targetScrollTop = Math.max(0, Math.min(target.targetScrollTop, maxScroll));
                    
                    if (!target.isSmoothScrolling) {
                        target.isSmoothScrolling = true;
                        
                        const easeRenderLoop = () => {
                            const diff = target.targetScrollTop - target.scrollTop;
                            if (Math.abs(diff) > 0.1) {
                                // Linear interpolate (lerp) 8% for maximum elasticity and buttery drag
                                target.scrollTop += diff * 0.08;
                                requestAnimationFrame(easeRenderLoop);
                            } else {
                                target.scrollTop = target.targetScrollTop;
                                target.isSmoothScrolling = false;
                            }
                        };
                        requestAnimationFrame(easeRenderLoop);
                    }
                }
            }
        };
        cardListEl.addEventListener('wheel', hardwareScrollBypass, { passive: false });
        pinnedListEl.addEventListener('wheel', hardwareScrollBypass, { passive: false });

        canvasContent.appendChild(listContainer);

        if (!list.trelloListId || list.trelloListId) { // Essentially just always true now, but retaining structure
            const sortableConfig = {
                group: 'kanban-cards',
                filter: '.add-card-btn',
                preventOnFilter: false,
                animation: 150,
                ghostClass: 'sortable-ghost',
                dragClass: 'sortable-drag',
                direction: 'vertical',
                swapThreshold: 0.5,
                revertOnSpill: true,
                delay: 50,
                delayOnTouchOnly: true,
                scroll: true,
                scrollSensitivity: 80,
                scrollSpeed: 20,
                bubbleScroll: true,
                onStart: function(evt) {
                    isGlobalDragging = true;
                },
                onEnd: function (evt) {
                    isGlobalDragging = false;
                    const fromId = evt.from.dataset.listId;
                    const toId = evt.to.dataset.listId;
                    if (!fromId || !toId) return;

                    const fromList = activeBoard.lists.find(l => l.id === fromId);
                    const toList = activeBoard.lists.find(l => l.id === toId);

                    const movedId = evt.item.dataset.cardId;
                    const movedItem = fromList.cards.find(c => String(c.id) === String(movedId));
                    if (!movedItem) return;

                    if (evt.to.classList.contains('pinned-list')) {
                        movedItem.isPinned = true;
                    } else if (evt.to.classList.contains('card-list')) {
                        movedItem.isPinned = false;
                    }

                    if (fromId !== toId) {
                        fromList.cards = fromList.cards.filter(c => String(c.id) !== String(movedId));
                        toList.cards.push(movedItem);
                        
                        const fromListEl = document.querySelector(`.kanban-list[data-id="${fromId}"]`);
                        const fromPinned = fromListEl.querySelector('.pinned-list') ? Array.from(fromListEl.querySelector('.pinned-list').children) : [];
                        const fromNormal = fromListEl.querySelector('.card-list') ? Array.from(fromListEl.querySelector('.card-list').children) : [];
                        const fromDomCards = [...fromPinned, ...fromNormal].filter(el => el.classList && el.classList.contains('card'));
                        const fromOrdered = fromDomCards.map(el => el.dataset.cardId);
                        fromList.cards.sort((a,b) => fromOrdered.indexOf(String(a.id)) - fromOrdered.indexOf(String(b.id)));
                    }

                    const toListEl = document.querySelector(`.kanban-list[data-id="${toId}"]`);
                    const toPinned = toListEl.querySelector('.pinned-list') ? Array.from(toListEl.querySelector('.pinned-list').children) : [];
                    const toNormal = toListEl.querySelector('.card-list') ? Array.from(toListEl.querySelector('.card-list').children) : [];
                    const toDomCards = [...toPinned, ...toNormal].filter(el => el.classList && el.classList.contains('card'));
                    const toOrdered = toDomCards.map(el => el.dataset.cardId);
                    toList.cards.sort((a,b) => toOrdered.indexOf(String(a.id)) - toOrdered.indexOf(String(b.id)));
                    
                    saveState();
                    
                    // Render locally ONLY to immediately sync the CSS pin statuses flawlessly back into the UI
                    render();
                    
                    const isTrelloCard = movedItem.isTrelloTask || movedItem.isTrello;
                    if (isTrelloCard) {
                        const trelloKey = localStorage.getItem('trelloKey');
                        const trelloToken = localStorage.getItem('trelloToken');
                        
                        const newJsIndex = toList.cards.findIndex(c => String(c.id) === String(movedItem.id));
                        
                        let prevTrelloCard = toList.cards.slice(0, newJsIndex).reverse().find(c => c.pos !== undefined);
                        let nextTrelloCard = toList.cards.slice(newJsIndex + 1).find(c => c.pos !== undefined);
                        
                        let newPos = 'bottom';
                        if (!prevTrelloCard && !nextTrelloCard) {
                            newPos = 'bottom';
                        } else if (!prevTrelloCard) {
                            newPos = 'top';
                        } else if (!nextTrelloCard) {
                            newPos = 'bottom';
                        } else {
                            newPos = (prevTrelloCard.pos + nextTrelloCard.pos) / 2;
                        }
                        
                        let url = `https://api.trello.com/1/cards/${movedItem.id}?pos=${newPos}&key=${trelloKey}&token=${trelloToken}`;
                        
                        const targetTrelloListId = toList.trelloListId || toList.trelloTasksListId || toList.trelloTasks2ListId;
                        const targetTrelloBoardId = toList.trelloBoardId || toList.trelloTasksBoardId || toList.trelloTasks2BoardId;
                        if (fromId !== toId && targetTrelloListId) {
                            url += `&idList=${targetTrelloListId}`;
                            if (targetTrelloBoardId) url += `&idBoard=${targetTrelloBoardId}`;
                        } else if (fromId !== toId && !targetTrelloListId) {
                            fetch(`https://api.trello.com/1/cards/${movedItem.id}?key=${trelloKey}&token=${trelloToken}`, {
                                method: 'DELETE'
                            }).then(res => {
                                if (res.ok) {
                                    showToast("Card deleted from Trello and converted to local!");
                                    movedItem.isTrello = false;
                                    movedItem.isTrelloTask = false;
                                    movedItem.id = 'loc_' + Date.now().toString();
                                    saveState();
                                    render();
                                }
                            }).catch(e => console.error("Trello API Delete Error", e));
                            
                            if (fromId !== toId) render();
                            return; 
                        }
                        
                        fetch(url, { method: 'PUT' }).then(res => {
                            if (!res.ok) throw new Error("Pos Update Failed");
                            
                            // Immediately override pos property locally to prevent bouncing if dragged again quickly
                            movedItem.pos = (newPos === 'top') ? ((nextTrelloCard ? nextTrelloCard.pos : 1000) / 2) : 
                                            (newPos === 'bottom') ? ((prevTrelloCard ? prevTrelloCard.pos : 0) + 1024) : newPos; 
                                            
                            showToast("Card reordered in Trello!");
                        }).catch(e => console.error("Trello API Order Update Error", e));
                    } else if (!isTrelloCard && fromId !== toId) {
                        const targetTrelloListId = toList.trelloListId || toList.trelloTasksListId || toList.trelloTasks2ListId;
                        if (targetTrelloListId) {
                            const trelloKey = localStorage.getItem('trelloKey');
                            const trelloToken = localStorage.getItem('trelloToken');
                            
                            const newPos = 'bottom';
                            const createUrl = `https://api.trello.com/1/cards?idList=${targetTrelloListId}&name=${encodeURIComponent(movedItem.title)}&pos=${newPos}&key=${trelloKey}&token=${trelloToken}`;
                            
                            fetch(createUrl, { method: 'POST' }).then(res => res.json()).then(newCard => {
                                movedItem.id = newCard.id;
                                if (toList.trelloTasksListId) {
                                    movedItem.isTrelloTask = true;
                                } else if (toList.trelloTasks2ListId) {
                                    movedItem.isTrelloTask2 = true;
                                } else {
                                    movedItem.isTrello = true;
                                }
                                
                                showToast("Card successfully synced to Trello!");
                                saveState();
                                render(); 
                            }).catch(e => {
                                showToast("Failed to create card in Trello!");
                                console.error(e);
                            });
                        }
                    }
                    
                    if (fromId !== toId) {
                        if (movedItem.isPipedrive && toList.pipedriveStageId && pipedriveDomain && pipedriveToken) {
                            const realDealId = String(movedItem.id).replace('pd_', '');
                            const newStageId = toList.pipedriveStageId;
                            
                            fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/deals/${realDealId}?api_token=${pipedriveToken}`, {
                                method: 'PUT',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ stage_id: newStageId })
                            }).catch(err => console.error("Pipedrive Drag Sync Failed:", err));
                        }
                        render();
                    }
                }
            };
            
            new Sortable(cardListEl, sortableConfig);
            if (pinnedListEl) new Sortable(pinnedListEl, sortableConfig);
        }
    });

    // White Screen button, same look as "Add another list", sits right next to it
    const whiteScreenBtn = document.createElement('button');
    whiteScreenBtn.className = 'kanban-add-list-btn kanban-white-screen-btn';
    whiteScreenBtn.textContent = 'White Screen';
    whiteScreenBtn.onclick = () => window.openWhiteScreen();
    canvas.appendChild(whiteScreenBtn);

    const addListBtn = document.createElement('button');
    addListBtn.className = 'kanban-add-list-btn';
    addListBtn.innerHTML = `+ Add another list`;
    if(addListBtn) addListBtn.onclick = () => {
        const rect = canvas.getBoundingClientRect();
        const screenCenterX = window.innerWidth / 2;
        const screenCenterY = window.innerHeight / 2;
        
        let nx = ((screenCenterX - rect.left) - activeBoard.camera.x) / activeBoard.camera.z - 160;
        let ny = ((screenCenterY - rect.top) - activeBoard.camera.y) / activeBoard.camera.z - 100;
        
        const len = activeBoard.lists.length;
        if (len > 0) {
            nx += (len % 6) * 30;
            ny += (len % 6) * 30;
        }

        const newListId = 'list-' + Date.now();
        activeBoard.lists.push({ 
            id: newListId, 
            title: "New List", 
            cards: [], 
            x: nx, 
            y: ny 
        });
        saveState();
        render();

        setTimeout(() => {
            const newListEl = document.querySelector(`.kanban-list[data-id="${newListId}"]`);
            if (newListEl) {
                const titleEl = newListEl.querySelector('.editable-board-title');
                if (titleEl) titleEl.click();
            }
        }, 50);
    };
    canvas.appendChild(addListBtn);
    
    appContainer.appendChild(canvas);


    if (typeof animatingOutIds !== 'undefined' && animatingOutIds.size > 0) {
        const ids = Array.from(animatingOutIds);
        animatingOutIds.clear();

        void canvasContent.offsetWidth; 

        ids.forEach(tid => {
            const el = document.querySelector(`.kanban-list[data-id="${tid}"]`);
            if (el) {
                const pConn = activeBoard.connections && activeBoard.connections.find(c => c.target === tid);
                if (pConn && typeof animatingOrigins !== 'undefined') {
                    const cacheKey = pConn.source + '-' + (pConn.sourcePort || 'right');
                    const cachedPort = animatingOrigins[cacheKey];
                    if (cachedPort) {
                        el.style.transition = 'none';
                        el.style.left = `${cachedPort.px - (el.offsetWidth / 2)}px`;
                        el.style.top = `${cachedPort.py - (el.offsetHeight / 2)}px`;
                    }
                }
            }
        });

        void canvasContent.offsetWidth;

        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                ids.forEach(tid => {
                    const el = document.querySelector(`.kanban-list[data-id="${tid}"]`);
                    if (el) {
                        el.style.transition = '';
                        el.classList.remove('hidden-list');
                        const listData = activeBoard.lists.find(l => l.id === tid);
                        if (listData) {
                            el.style.left = `${listData.x}px`;
                            el.style.top = `${listData.y}px`;
                        }
                    }
                });
                
                setTimeout(() => updateConnections(), 360);
            });
        });
    }

    updateAllTrackersSummaries(activeBoard);

    const rootBoardHeader = document.createElement('div');
    rootBoardHeader.style.position = 'fixed';
    rootBoardHeader.style.top = '16px';
    rootBoardHeader.style.left = '40px';
    rootBoardHeader.style.display = 'flex';
    rootBoardHeader.style.alignItems = 'center';
    rootBoardHeader.style.gap = '16px';
    rootBoardHeader.style.zIndex = '100';

    const boardTitleEl = document.createElement('h2');
    boardTitleEl.textContent = activeBoard.title;
    boardTitleEl.className = 'editable-board-title';
    boardTitleEl.style.color = 'white';
    boardTitleEl.style.margin = '0';
    boardTitleEl.style.fontSize = '24px';
    boardTitleEl.title = 'Click to rename Workspace';
    
    if(boardTitleEl) boardTitleEl.onclick = (e) => {
        boardTitleEl.contentEditable = 'true';
        boardTitleEl.classList.add('editing');
        boardTitleEl.focus();
        
        if (document.caretRangeFromPoint) {
            const caret = document.caretRangeFromPoint(e.clientX, e.clientY);
            if (caret) {
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(caret);
            }
        } else if (document.caretPositionFromPoint) {
            const pos = document.caretPositionFromPoint(e.clientX, e.clientY);
            if (pos) {
                const sel = window.getSelection();
                sel.collapse(pos.offsetNode, pos.offset);
            }
        }
    };
    
    boardTitleEl.onblur = () => {
        boardTitleEl.contentEditable = 'false';
        boardTitleEl.classList.remove('editing');
        const newTitle = boardTitleEl.textContent.trim();
        if (newTitle && newTitle !== activeBoard.title) {
            activeBoard.title = newTitle;
            saveState();
            render();
            showToast("Workspace renamed!");
        } else {
            boardTitleEl.textContent = activeBoard.title;
        }
    };
    
    boardTitleEl.onkeydown = (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            boardTitleEl.blur();
        }
    };
    
    const trelloSettingsBtn = document.createElement('button');
    trelloSettingsBtn.className = 'nav-btn-outline';
    trelloSettingsBtn.style.padding = '4px 8px';
    trelloSettingsBtn.style.fontSize = '12px';
    trelloSettingsBtn.style.marginLeft = '16px';
    trelloSettingsBtn.innerHTML = activeBoard.trelloBoardId ? 
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg> Trello Link: On` : 
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg> Link Trello`;
    if(trelloSettingsBtn) trelloSettingsBtn.onclick = openTrelloSettingsModal;
    
    const pipedriveSettingsBtn = document.createElement('button');
    pipedriveSettingsBtn.className = 'nav-btn-outline';
    pipedriveSettingsBtn.style.padding = '4px 8px';
    pipedriveSettingsBtn.style.fontSize = '12px';
    pipedriveSettingsBtn.style.marginLeft = '8px';
    pipedriveSettingsBtn.innerHTML = activeBoard.pipedrivePipelineId ? 
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="9" ry="3"></ellipse><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"></path><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"></path></svg> Pipedrive Link: On` :
        `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="9" ry="3"></ellipse><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"></path><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"></path></svg> Link Pipedrive`;
    if(pipedriveSettingsBtn) pipedriveSettingsBtn.onclick = openPipedriveSettingsModal;
    
    const rootDelBtn = document.createElement('button');
    rootDelBtn.className = 'icon-btn';
    rootDelBtn.style.padding = '4px 8px';
    rootDelBtn.style.fontSize = '12px';
    rootDelBtn.style.color = 'rgba(255, 255, 255, 0.7)';
    rootDelBtn.style.border = '1px solid rgba(255, 255, 255, 0.3)';
    rootDelBtn.style.borderRadius = '4px';
    rootDelBtn.style.background = 'transparent';
    rootDelBtn.style.marginLeft = 'auto'; // push delete to right
    rootDelBtn.innerHTML = 'Delete Workspace';
    if(rootDelBtn) rootDelBtn.onclick = () => deleteBoard(activeBoard.id);
    
    rootBoardHeader.appendChild(boardTitleEl);
    rootBoardHeader.appendChild(trelloSettingsBtn);
    rootBoardHeader.appendChild(pipedriveSettingsBtn);
    rootBoardHeader.appendChild(rootDelBtn);
    appContainer.appendChild(rootBoardHeader);

    // Restore scroll positions for lists after layout calculation
    requestAnimationFrame(() => {
        document.querySelectorAll('.kanban-list').forEach(listEl => {
            const id = listEl.dataset.id;
            const cardList = listEl.querySelector('.card-list');
            if (id && cardList && window.listScrolls && window.listScrolls[id] !== undefined) {
                cardList.scrollTop = window.listScrolls[id];
            }
        });
        updateConnections();
    });
}



function renderTimerApp(activeBoard) {
    document.body.style.background = '';
    appContainer.style.padding = '';
    let savedScrollPos = 0;
    const existingList = document.getElementById('ui-card-list');
    if (existingList) savedScrollPos = existingList.scrollTop;

    const listContainer = document.createElement('div');
    listContainer.className = 'list-container';
    
    const header = document.createElement('div');
    header.className = 'list-header';
    
    const titleH2 = document.createElement('h2');
    titleH2.textContent = activeBoard.title;
    titleH2.className = 'editable-board-title';
    titleH2.title = 'Click to rename';
    
    if(titleH2) titleH2.onclick = (e) => {
        titleH2.contentEditable = 'true';
        titleH2.classList.add('editing');
        titleH2.focus();
        
        if (document.caretRangeFromPoint) {
            const caret = document.caretRangeFromPoint(e.clientX, e.clientY);
            if (caret) {
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(caret);
            }
        } else if (document.caretPositionFromPoint) {
            const pos = document.caretPositionFromPoint(e.clientX, e.clientY);
            if (pos) {
                const sel = window.getSelection();
                sel.collapse(pos.offsetNode, pos.offset);
            }
        }
    };
    
    titleH2.onblur = () => {
        titleH2.contentEditable = 'false';
        titleH2.classList.remove('editing');
        const newTitle = titleH2.textContent.trim();
        if (newTitle && newTitle !== activeBoard.title) {
            activeBoard.title = newTitle;
            saveState();
            render();
            showToast("Board renamed!");
        } else {
            titleH2.textContent = activeBoard.title;
        }
    };
    
    titleH2.onkeydown = (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            titleH2.blur();
        }
    };

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'icon-btn';
    if(deleteBtn) deleteBtn.onclick = () => deleteBoard(activeBoard.id);
    deleteBtn.title = 'Delete Board';
    deleteBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`;

    header.appendChild(titleH2);
    header.appendChild(deleteBtn);
    listContainer.appendChild(header);

    const cardListEl = document.createElement('div');
    cardListEl.className = 'card-list';
    cardListEl.id = `ui-card-list`;

    activeBoard.cards.forEach(card => {
        const cardEl = document.createElement('div');
        cardEl.className = 'card';
        if(cardEl) cardEl.onclick = () => openTimerModal(card.id, null);

        const titleEl = document.createElement('div');
        titleEl.className = 'card-title';
        titleEl.textContent = card.title;
        cardEl.appendChild(titleEl);

        if (card.dueDate) {
            const badgesEl = document.createElement('div');
            badgesEl.className = 'card-badges';

            const due = new Date(card.dueDate);
            const now = new Date();
            const diffMs = due - now;

            if (diffMs > 0) {
                const dateBadge = document.createElement('div');
                dateBadge.className = 'badge badge-date';
                dateBadge.innerHTML = `${clockIcon} ${due.toLocaleString('en-US', { month: 'short', day: 'numeric' })}`;
                badgesEl.appendChild(dateBadge);
            }

            const timerBadge = document.createElement('div');
            timerBadge.className = 'badge badge-timer';
            let timerHtml = `${stopwatchIcon} `;
            
            if (diffMs <= 0) {
                timerBadge.classList.add('overdue');
                timerHtml += 'Overdue';
            } else {
                const totalMins = Math.floor(diffMs / 60000);
                const d = Math.floor(totalMins / 1440);
                const h = Math.floor((totalMins % 1440) / 60);
                const m = totalMins % 60;

                if (d < 1) timerBadge.classList.add('urgent');

                let timeLeft = '';
                if (d > 0) timeLeft += `${d}d `;
                if (h > 0 || d > 0) timeLeft += `${h}h `;
                timeLeft += `${m}m`;
                timerHtml += timeLeft.trim();
            }

            timerBadge.innerHTML = timerHtml;
            badgesEl.appendChild(timerBadge);
            cardEl.appendChild(badgesEl);
        }
        cardListEl.appendChild(cardEl);
    });

    listContainer.appendChild(cardListEl);

    let scrollRAF = null;
    let lastScrollY = 0;
    if(listContainer) listContainer.addEventListener('dragover', (e) => {
        const rect = listContainer.getBoundingClientRect();
        let dist = 0;
        if (e.clientY < rect.top + 100) dist = -15;
        else if (e.clientY > rect.bottom - 100) dist = 15;
        
        if (dist !== 0) {
            lastScrollY = dist;
            if (!scrollRAF) {
                const doScroll = () => {
                    if (lastScrollY !== 0) {
                        cardListEl.scrollTop += lastScrollY;
                        scrollRAF = requestAnimationFrame(doScroll);
                    } else {
                        scrollRAF = null;
                    }
                };
                scrollRAF = requestAnimationFrame(doScroll);
            }
        } else {
            lastScrollY = 0;
        }
    });
    if(listContainer) listContainer.addEventListener('dragleave', () => lastScrollY = 0);
    if(listContainer) listContainer.addEventListener('drop', () => lastScrollY = 0);

    const addBtn = document.createElement('button');
    addBtn.className = 'add-card-btn';
    addBtn.innerHTML = `
            <span style="display:flex; align-items:center; gap:8px;">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>
                Add a card
            </span>
        `;

    if(addBtn) addBtn.onclick = () => {
        newCardTitle.value = '';
        if (newCardDays) newCardDays.value = 0;
        if (newCardHours) newCardHours.value = 0;
        if (newCardMins) newCardMins.value = 0;
        
        const addCardTimerSection = document.getElementById('addCardTimerSection');
        if (addCardTimerSection) addCardTimerSection.style.display = 'block';
        const addCardPasswordGroup = document.getElementById('addCardPasswordGroup');
        if (addCardPasswordGroup) addCardPasswordGroup.style.display = 'block';
        
        const modalTitle = document.querySelector('#addCardModal h3');
        const modalLabel = document.querySelector('#addCardModal label');
        const addConfirmBtn = document.getElementById('confirmAddBtn');
        
        if (modalTitle) modalTitle.textContent = 'Add New Account';
        if (modalLabel) modalLabel.textContent = 'Account Email';
        if (newCardTitle) newCardTitle.placeholder = 'e.g. name123@gmail.com';
        if (addConfirmBtn) addConfirmBtn.textContent = 'Add Account';

        addCardModal.classList.add('active');
        setTimeout(() => newCardTitle.focus(), 50);
    };
    listContainer.appendChild(addBtn);

    appContainer.appendChild(listContainer);

    if (savedScrollPos > 0) {
        cardListEl.scrollTop = savedScrollPos;
    }

    new Sortable(cardListEl, {
        animation: 150,
        ghostClass: 'sortable-ghost',
        dragClass: 'sortable-drag',
        direction: 'vertical',
        revertOnSpill: true,
        delay: 50,
        delayOnTouchOnly: true,
        scroll: true,
        scrollSensitivity: 80,
        scrollSpeed: 20,
        bubbleScroll: true,
        onStart: function(evt) {
            isGlobalDragging = true;
        },
        onEnd: function (evt) {
            isGlobalDragging = false;
            if (evt.oldIndex !== evt.newIndex) {
                const [movedItem] = activeBoard.cards.splice(evt.oldIndex, 1);
                activeBoard.cards.splice(evt.newIndex, 0, movedItem);
                saveState();
            }
        }
    });

    const hasAnyFilter = (activeBoard.happinessFilters && Object.keys(activeBoard.happinessFilters).some(k => activeBoard.happinessFilters[k])) || 
                         (activeBoard.serviceFilters && Object.keys(activeBoard.serviceFilters).some(k => activeBoard.serviceFilters[k]));
                         
    if (hasAnyFilter) {
        const btnText = 'Clear Filter';
        const clearBtn = document.createElement('button');
        clearBtn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg> ${btnText}`;
        clearBtn.style.position = 'fixed';
        clearBtn.style.top = '80px';
        clearBtn.style.left = '50%';
        clearBtn.style.transform = 'translateX(-50%)';
        clearBtn.style.zIndex = '9999';
        clearBtn.style.padding = '12px 24px';
        clearBtn.style.background = '#0c66e4';
        clearBtn.style.color = 'white';
        clearBtn.style.border = 'none';
        clearBtn.style.borderRadius = '24px';
        clearBtn.style.boxShadow = '0 8px 16px rgba(12, 102, 228, 0.3)';
        clearBtn.style.fontWeight = '600';
        clearBtn.style.fontSize = '14px';
        clearBtn.style.cursor = 'pointer';
        clearBtn.style.display = 'flex';
        clearBtn.style.alignItems = 'center';
        clearBtn.style.gap = '8px';
        clearBtn.style.transition = 'all 0.2s';
        
        clearBtn.onmouseenter = () => clearBtn.style.background = '#0052cc';
        clearBtn.onmouseleave = () => clearBtn.style.background = '#0c66e4';
        
        if(clearBtn) clearBtn.onclick = () => {
            activeBoard.happinessFilters = {};
            activeBoard.serviceFilters = {};
            saveState();
            render();
        };
        appContainer.appendChild(clearBtn);
    }
}

// Add Card Flow
if(closeAddModal) closeAddModal.onclick = () => addCardModal.classList.remove('active');

if(closeExternalLinkModal) {
    closeExternalLinkModal.onclick = () => {
        if(setExternalLinkModal) setExternalLinkModal.classList.remove('active');
    };
}
if(saveExternalLinkBtn) {
    saveExternalLinkBtn.onclick = () => {
        if(activeExternalLinkListId && externalLinkInput) {
            const newLink = externalLinkInput.value;
            const activeBoard = boards.find(b => b.id === activeBoardId);
            if (activeBoard) {
                if (!activeBoard.listLinks) activeBoard.listLinks = {};
                if (newLink.trim() === '') {
                    delete activeBoard.listLinks[activeExternalLinkListId];
                } else {
                    activeBoard.listLinks[activeExternalLinkListId] = newLink.trim();
                }
                saveState();
                render();
            }
        }
        if(setExternalLinkModal) setExternalLinkModal.classList.remove('active');
    };
}
if(externalLinkInput) {
    externalLinkInput.onkeydown = (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            saveExternalLinkBtn.click();
        }
    };
}

const modalLinkAccountsBtn = document.getElementById('modalLinkAccountsBtn');
if (modalLinkAccountsBtn) {
    if(modalLinkAccountsBtn) modalLinkAccountsBtn.onclick = () => {
        const popup = document.getElementById('createPostModal');
        if (popup) popup.classList.remove('active');
        window.activeSocialTab = 'accounts';
        const activeBoard = boards.find(b => b.id === activeBoardId);
        if (activeBoard) renderSocialSchedulerApp(activeBoard);
    };
}
if(confirmAddBtn) confirmAddBtn.onclick = async () => {
    const title = newCardTitle.value.trim();
    if (title) {
        const activeBoard = boards.find(b => b.id === activeBoardId);
        
        if (activeBoard.type === 'kanban') {
            const list = activeBoard.lists.find(l => l.id === activeTargetListId);
            
            if (list.trelloTasksListId || list.trelloTasks2ListId) {
                const targetTrelloListId = list.trelloTasksListId || list.trelloTasks2ListId;
                const isTask2 = targetTrelloListId === list.trelloTasks2ListId;
                
                const trelloKey = localStorage.getItem('trelloKey');
                const trelloToken = localStorage.getItem('trelloToken');
                if (!trelloKey || !trelloToken) {
                    showToast("Trello credentials missing!");
                    return;
                }
                
                confirmAddBtn.textContent = 'Adding...';
                confirmAddBtn.disabled = true;
                
                try {
                    const res = await fetch(`https://api.trello.com/1/cards?idList=${targetTrelloListId}&name=${encodeURIComponent(title)}&key=${trelloKey}&token=${trelloToken}`, {
                        method: 'POST'
                    });
                    if (!res.ok) throw new Error("Failed to create Trello card");
                    
                    const newTrelloCard = await res.json();
                    
                    if (!list.cards) list.cards = [];
                    list.cards.push({
                        id: newTrelloCard.id,
                        title: title,
                        pos: newTrelloCard.pos,
                        color: 'default',
                        ...(isTask2 ? { isTrelloTask2: true } : { isTrelloTask: true })
                    });
                    
                    showToast("Task created in Trello!");
                    
                    window.expandedTrelloLists = window.expandedTrelloLists || new Set();
                    window.expandedTrelloLists.add(list.id + (isTask2 ? '_t2' : '_t1'));
                    
                    saveState();
                    if (document.activeElement) document.activeElement.blur();
                    render();
                    addCardModal.classList.remove('active');
                } catch(e) {
                    console.error("Error creating task:", e);
                    showToast("Failed to create task.");
                } finally {
                    confirmAddBtn.textContent = 'Add Task';
                    confirmAddBtn.disabled = false;
                }
                
                return; // Stop here and prevent default local saving behavior since we handled it
            } else if (list.pipedriveStageId) {
                if (!pipedriveDomain || !pipedriveToken) {
                    showToast("Pipedrive credentials missing!");
                    return;
                }
                
                confirmAddBtn.textContent = 'Adding...';
                confirmAddBtn.disabled = true;
                
                try {
                    const pipedriveExtras = document.getElementById('pipedriveExtras');
                    let dealValue = '';
                    let waLink = '';
                    let noteContent = '';
                    if (pipedriveExtras && pipedriveExtras.style.display !== 'none') {
                        const valInput = document.getElementById('newDealValue');
                        const waInput = document.getElementById('newDealWaLink');
                        const noteInput = document.getElementById('newDealNote');
                        if (valInput) dealValue = valInput.value.trim();
                        if (waInput && waInput.value.trim()) {
                            let rawWa = waInput.value.trim();
                            if (rawWa.indexOf('http') === -1 && rawWa.indexOf('wa.me') === -1) {
                                let cWa = rawWa.replace(/\D/g, '');
                                if (cWa.startsWith('05')) cWa = '966' + cWa.substring(1);
                                else if (!cWa.startsWith('96')) {
                                    if (cWa.startsWith('0')) cWa = cWa.substring(1);
                                    cWa = '966' + cWa;
                                }
                                waLink = `https://wa.me/+${cWa}`;
                            } else {
                                waLink = rawWa;
                            }
                        }
                        if (noteInput) noteContent = noteInput.value.trim();
                    }

                    let personId = null;
                    const contactName = title;
                    if (contactName) {
                        const personRes = await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/persons?api_token=${pipedriveToken}`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ name: contactName })
                        });
                        if (personRes.ok) {
                            const personData = await personRes.json();
                            if (personData && personData.data) personId = personData.data.id;
                        }
                    }

                    let waFieldKey = activeBoard.pipedriveWhatsappField || null;
                    let noteFieldKey = null;

                    if (waLink || noteContent) {
                        try {
                            const fieldsRes = await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/dealFields?api_token=${pipedriveToken}`);
                            if (fieldsRes.ok) {
                                const fPayload = await fieldsRes.json();
                                const fields = fPayload.data || [];
                                
                                if (!waFieldKey && waLink) {
                                    const waField = fields.find(f => f.name.toLowerCase().includes('wa link') || f.name.toLowerCase().includes('whatsapp'));
                                    if (waField) waFieldKey = waField.key;
                                }
                                
                                if (noteContent) {
                                    const nf = fields.find(f => f.name.toLowerCase() === 'note' || f.name.toLowerCase() === 'notes');
                                    if (nf) noteFieldKey = nf.key;
                                }
                            }
                        } catch(e) { console.warn("Could not fetch deal fields", e); }
                    }

                    const payload = {
                        title: title,
                        stage_id: list.pipedriveStageId,
                        status: 'open'
                    };
                    if (dealValue) payload.value = parseFloat(dealValue);
                    if (personId) payload.person_id = personId;
                    if (waFieldKey && waLink) payload[waFieldKey] = waLink;
                    if (noteFieldKey && noteContent) payload[noteFieldKey] = noteContent;

                    const res = await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/deals?api_token=${pipedriveToken}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload)
                    });
                    
                    if (!res.ok) throw new Error("Failed to create Pipedrive deal");
                    
                    const pData = await res.json();
                    if (!pData || !pData.data) throw new Error("Invalid response from Pipedrive");
                    
                    const newDeal = pData.data;

                    if (noteContent && !noteFieldKey && newDeal && newDeal.id) {
                        try {
                            await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/notes?api_token=${pipedriveToken}`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ deal_id: newDeal.id, content: noteContent })
                            });
                        } catch(e) { console.warn("Failed to add native note", e); }
                    }
                    
                    if (!list.cards) list.cards = [];
                    list.cards.push({
                        id: `pd_${newDeal.id}`,
                        title: newDeal.title,
                        rawTitle: newDeal.title,
                        actualValue: newDeal.value || 0,
                        pipedriveData: newDeal,
                        pos: 999999,
                        isPipedrive: true,
                        color: 'default'
                    });
                    
                    showToast("Deal created in Pipedrive!");
                    
                    saveState();
                    if (document.activeElement) document.activeElement.blur();
                    render();
                    addCardModal.classList.remove('active');
                } catch(e) {
                    console.error("Error creating deal:", e);
                    showToast("Failed to create deal.");
                } finally {
                    confirmAddBtn.textContent = 'Add Deal';
                    confirmAddBtn.disabled = false;
                }
                
                return;
            } else {
                const newLocalCard = { id: Date.now().toString(), title, dueDate: null };
                if (list.isNewClients) {
                    newLocalCard.serviceChecklist = [];
                }
                
                if (list.isMoneySmelling) {
                    const pipedriveExtras = document.getElementById('pipedriveExtras');
                    if (pipedriveExtras && pipedriveExtras.style.display !== 'none') {
                        const valInput = document.getElementById('newDealValue');
                        if (valInput && valInput.value.trim()) {
                            newLocalCard.dealValue = Number(valInput.value);
                        }
                    }
                }
                list.cards.push(newLocalCard);
            }
        } else {
            let dueDate = null;
            if (newCardDays && newCardHours && newCardMins) {
                const d = parseInt(newCardDays.value) || 0;
                const h = parseInt(newCardHours.value) || 0;
                const m = parseInt(newCardMins.value) || 0;
                if (d > 0 || h > 0 || m > 0) {
                    const ms = (d * 86400000) + (h * 3600000) + (m * 60000);
                    dueDate = new Date(Date.now() + ms).toISOString();
                }
            }
            const passwordNode = document.getElementById('newCardPassword');
            const password = passwordNode ? passwordNode.value.trim() : '';
            activeBoard.cards.push({ id: Date.now().toString(), title, dueDate, password });
        }

        saveState();
        addCardModal.classList.remove('active');
        if (document.activeElement) {
            document.activeElement.blur();
        }
        render();
        showToast(activeBoard.type === 'kanban' ? "Card added!" : "Account added!");
    }
};
newCardTitle.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); confirmAddBtn.click(); } };

// Timers / Details Modal Flow
let deleteConfirmTimeout = null;

function openTimerModal(cardId, listId) {
    const activeBoard = boards.find(b => b.id === activeBoardId);
    let card = null;

    if (activeBoard.type === 'kanban') {
        const list = activeBoard.lists.find(l => l.id === listId);
        if (list) card = list.cards.find(c => c.id === cardId);
    } else {
        card = activeBoard.cards.find(c => c.id === cardId);
    }
    
    if (!card) return;
    
    activeCardId = cardId;
    activeTargetListId = listId;

    const servicesSection = document.getElementById('servicesSection');
    const servicesSectionTitle = document.getElementById('servicesSectionTitle');
    const servicesList = document.getElementById('servicesList');
    const servicesAddRow = document.getElementById('servicesAddRow');
    const servicesItemInput = document.getElementById('servicesItemInput');
    const financialsSection = document.getElementById('financialsSection');
    const editDealValue = document.getElementById('editDealValue');
    const editDainValue = document.getElementById('editDainValue');
    const saveFinancialsBtn = document.getElementById('saveFinancialsBtn');

    if (activeBoard.type === 'kanban') {
        modalTitle.textContent = 'Card Options';
        if (timerInputsSection) timerInputsSection.style.display = 'none';
        if (removeTimerBtn) removeTimerBtn.style.display = 'none';
        if (saveTimerBtn) saveTimerBtn.style.display = 'none';
        
        const list = activeBoard.lists.find(l => l.id === listId);
        
        if (list && list.isNewClients) {
            modalTitle.textContent = card.title || 'New Client';
            deleteCardBtn.textContent = 'Delete Client';
            deleteCardBtn.style.width = '100%';

            if (financialsSection) financialsSection.style.display = 'flex';
            if (servicesSection) servicesSection.style.display = 'flex';
            if (servicesSectionTitle) servicesSectionTitle.textContent = 'Agreed Services Checklist';
            if (servicesAddRow) servicesAddRow.style.display = 'flex';
            if (servicesItemInput) servicesItemInput.value = '';

            renderCardChecklistEditor(card, {
                emptyText: ''
            });
        } else if (list && (list.isClientHappiness || list.isMoneySmelling)) {
            deleteCardBtn.textContent = 'Delete Client';
            deleteCardBtn.style.width = '100%';
            if (financialsSection) financialsSection.style.display = list.isMoneySmelling ? 'flex' : 'none';
            if (servicesSectionTitle) servicesSectionTitle.textContent = 'Provided Services';
            if (servicesAddRow) servicesAddRow.style.display = 'none';
            if (servicesItemInput) servicesItemInput.value = '';
            
            if (servicesSection && servicesList) {
                servicesSection.style.display = 'flex';
                servicesList.innerHTML = '';
                
                const availableServices = [
                    { name: 'Store', icon: '🛍️' },
                    { name: 'Paid Ads', icon: '🚀' },
                    { name: 'Social Media', icon: '📱' },
                    { name: 'SEO', icon: '🔎' },
                    { name: 'WA API', icon: '💬' },
                    { name: 'Website monitoring', icon: '⚡' },
                    { name: 'Marketplaces', icon: '🛒' }
                ];
                
                if (!card.services) card.services = [];
                
                availableServices.forEach(item => {
                    const svc = item.name;
                    
                    const label = document.createElement('label');
                    label.style.display = 'flex';
                    label.style.alignItems = 'center';
                    label.style.gap = '10px';
                    label.style.cursor = 'pointer';
                    label.style.fontSize = '15px';
                    label.style.fontWeight = '500';
                    label.style.color = 'var(--text-color)';
                    label.style.userSelect = 'none';
                    label.style.webkitUserSelect = 'none';
                    
                    const cb = document.createElement('input');
                    cb.type = 'checkbox';
                    cb.checked = card.services.includes(svc);
                    cb.style.display = 'none'; // hide the native checkbox
                    
                    const fakeCb = document.createElement('div');
                    fakeCb.style.width = '20px';
                    fakeCb.style.height = '20px';
                    fakeCb.style.borderRadius = '5px';
                    fakeCb.style.border = '2px solid #dfe1e6';
                    fakeCb.style.display = 'flex';
                    fakeCb.style.alignItems = 'center';
                    fakeCb.style.justifyContent = 'center';
                    fakeCb.style.transition = 'all 0.15s ease-in-out';
                    
                    const updateFakeCb = (isChecked) => {
                        if (isChecked) {
                            fakeCb.style.backgroundColor = '#0c66e4';
                            fakeCb.style.borderColor = '#0c66e4';
                            fakeCb.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
                        } else {
                            fakeCb.style.backgroundColor = 'transparent';
                            fakeCb.style.borderColor = '#dfe1e6';
                            fakeCb.innerHTML = '';
                        }
                    };
                    
                    updateFakeCb(cb.checked);
                    
                    cb.onchange = (e) => {
                        updateFakeCb(e.target.checked);
                        if (e.target.checked) {
                            if (!card.services.includes(svc)) card.services.push(svc);
                        } else {
                            card.services = card.services.filter(s => s !== svc);
                        }
                        saveState();
                        render();
                    };
                    
                    label.appendChild(cb);
                    label.appendChild(fakeCb);
                    
                    if (item.icon) {
                        const iconSpan = document.createElement('span');
                        iconSpan.style.display = 'flex';
                        iconSpan.style.alignItems = 'center';
                        iconSpan.style.justifyContent = 'center';
                        iconSpan.style.fontSize = '18px';
                        iconSpan.innerHTML = item.icon;
                        label.appendChild(iconSpan);
                    }
                    
                    label.appendChild(document.createTextNode(svc));
                    servicesList.appendChild(label);
                });
            }
        } else {
            deleteCardBtn.textContent = 'Delete Card';
            deleteCardBtn.style.width = '100%';
            if (financialsSection) financialsSection.style.display = 'none';
            if (servicesSection) servicesSection.style.display = 'none';
            if (servicesAddRow) servicesAddRow.style.display = 'none';
            if (servicesItemInput) servicesItemInput.value = '';
        }
    } else {
        modalTitle.textContent = card.title;
        if (timerInputsSection) timerInputsSection.style.display = 'flex';
        if (removeTimerBtn) removeTimerBtn.style.display = 'inline-block';
        if (saveTimerBtn) saveTimerBtn.style.display = 'inline-block';
        deleteCardBtn.textContent = 'Delete Account';
        deleteCardBtn.style.width = 'auto';
        if (servicesAddRow) servicesAddRow.style.display = 'none';
        if (servicesItemInput) servicesItemInput.value = '';

        const emailInput = document.getElementById('editCardEmail');
        const passwordInput = document.getElementById('editCardPassword');
        if (emailInput) emailInput.value = card.title || '';
        if (passwordInput) passwordInput.value = card.password || '';

        if (card.dueDate) {
            const diffMs = new Date(card.dueDate) - new Date();
            if (diffMs > 0) {
                const totalMins = Math.floor(diffMs / 60000);
                inputDays.value = Math.floor(totalMins / 1440);
                inputHours.value = Math.floor((totalMins % 1440) / 60);
                inputMins.value = totalMins % 60;
            } else {
                inputDays.value = 0;
                inputHours.value = 0;
                inputMins.value = 0;
            }
        } else {
            inputDays.value = 0;
            inputHours.value = 0;
            inputMins.value = 0;
        }
    }

    if (activeBoard.type !== 'kanban') {
        if (typeof servicesSection !== 'undefined' && servicesSection) {
            servicesSection.style.display = 'none';
        }
        if (typeof financialsSection !== 'undefined' && financialsSection) {
            financialsSection.style.display = 'none';
        }
    }

    if (editDealValue) {
        editDealValue.value = card.dealValue || '';
    }
    
    if (editDainValue) {
        editDainValue.value = card.dain || '';
    }
    
    if (saveFinancialsBtn) {
        saveFinancialsBtn.onclick = () => {
            if (editDealValue) {
                const val = editDealValue.value;
                if (val !== '') {
                    card.dealValue = parseInt(val) || 0;
                } else {
                    delete card.dealValue;
                }
            }
            if (editDainValue) {
                const val = editDainValue.value;
                if (val !== '') {
                    card.dain = parseInt(val) || 0;
                } else {
                    delete card.dain;
                }
            }
            saveState();
            render();
            
            saveFinancialsBtn.textContent = "Saved!";
            saveFinancialsBtn.style.background = "#00875a";
            setTimeout(() => {
                saveFinancialsBtn.textContent = "Save Financials";
                saveFinancialsBtn.style.background = "#0052cc";
            }, 1500);
        };
    }

    clearTimeout(deleteConfirmTimeout);
    deleteCardBtn.classList.remove('confirm-state');

    timerModal.classList.add('active');
    if (activeBoard.type !== 'kanban') setTimeout(() => { inputDays.focus(); }, 50);
}

let activeAdsCalcCardId = null;

function openAdsCalculatorModal(cardId) {
    const activeBoard = boards.find(b => b.id === activeBoardId);
    if (!activeBoard || activeBoard.type !== 'kanban') return;
    
    let targetCard = null;
    for (const list of activeBoard.lists) {
        const found = list.cards.find(c => c.id === cardId);
        if (found) {
            targetCard = found;
            break;
        }
    }
    if (!targetCard) return;
    
    activeAdsCalcCardId = cardId;
    
    const mTitle = document.getElementById('adsModalTitle');
    if (mTitle) {
        mTitle.innerText = `${targetCard.title || 'Task'} - Margin Calculator`;
        mTitle.title = `${targetCard.title || 'Task'} - Margin Calculator`;
    }
    
    const m = targetCard.adsMetrics || {};
    
    // Bind Inputs
    const iAOV = document.getElementById('calcAOV');
    const iFees = document.getElementById('calcFees');
    const iCOGS = document.getElementById('calcCOGS');
    const iTarget = document.getElementById('calcTarget');
    const iATC = document.getElementById('calcATC');
    const iCO = document.getElementById('calcCO');
    const iPUR = document.getElementById('calcPUR');

    // Initialize base inputs

    iAOV.value = m.calcAOV || 0;
    iFees.value = typeof m.calcFees !== 'undefined' ? m.calcFees : 1.5;
    iCOGS.value = m.calcCOGS || 0;
    iTarget.value = typeof m.calcTarget !== 'undefined' ? m.calcTarget : 20;
    iATC.value = typeof m.calcATC !== 'undefined' ? m.calcATC : 13.02;
    iCO.value = typeof m.calcCO !== 'undefined' ? m.calcCO : 9.26;
    iPUR.value = typeof m.calcPUR !== 'undefined' ? m.calcPUR : 6.37;

    const formatNum = (v) => parseFloat(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    const curSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1124.14 1256.39" style="width: 1em; height: 1em; vertical-align: middle; margin-right: 4px;"><path fill="currentColor" d="M699.62,1113.02h0c-20.06,44.48-33.32,92.75-38.4,143.37l424.51-90.24c20.06-44.47,33.31-92.75,38.4-143.37l-424.51,90.24Z"></path><path fill="currentColor" d="M1085.73,895.8c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.33v-135.2l292.27-62.11c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.27V66.13c-50.67,28.45-95.67,66.32-132.25,110.99v403.35l-132.25,28.11V0c-50.67,28.44-95.67,66.32-132.25,110.99v525.69l-295.91,62.88c-20.06,44.47-33.33,92.75-38.42,143.37l334.33-71.05v170.26l-358.3,76.14c-20.06,44.47-33.32,92.75-38.4,143.37l375.04-79.7c30.53-6.35,56.77-24.4,73.83-49.24l68.78-101.97v-.02c7.14-10.55,11.3-23.27,11.3-36.97v-149.98l132.25-28.11v270.4l424.53-90.28Z"></path></svg>`;

    const hydrateView = () => {
        const aov = parseFloat(iAOV.value) || 0;
        const fees = parseFloat(iFees.value) || 0;
        const cogs = parseFloat(iCOGS.value) || 0;
        const target = parseFloat(iTarget.value) || 0;
        
        let atcPct = parseFloat(iATC.value) || 0;
        let coPct = parseFloat(iCO.value) || 0;
        let purPct = parseFloat(iPUR.value) || 0;
        
        // Prevent div by zero
        if(atcPct <= 0) atcPct = 0.0001; else atcPct /= 100;
        if(coPct <= 0) coPct = 0.0001; else coPct /= 100;
        if(purPct <= 0) purPct = 0.0001; else purPct /= 100;

        // 1) Required Limits Math (Breakeven Requirements)
        const feesAmt = aov * (fees / 100);
        const targetAmt = aov * (target / 100);
        const beCPP = aov - cogs - feesAmt;
        
        const reqCPVC = beCPP * purPct;
        const reqCPATC = beCPP * (purPct / atcPct);
        const reqCPIC = beCPP * (purPct / coPct);
        const reqROAS = beCPP > 0 ? (aov / beCPP) : 0;
        const baselinePUR = aov > 0 ? (1 / aov) : 0;

        document.getElementById('outBeCPP').innerHTML = curSVG + formatNum(beCPP > 0 ? beCPP : 0);
        document.getElementById('outBeCPIC').innerHTML = curSVG + formatNum(reqCPIC > 0 ? reqCPIC : 0);
        document.getElementById('outBeCPATC').innerHTML = curSVG + formatNum(reqCPATC > 0 ? reqCPATC : 0);
        document.getElementById('outBeCPC').innerHTML = curSVG + formatNum(reqCPVC > 0 ? reqCPVC : 0);
        document.getElementById('outBeROAS').innerHTML = formatNum(reqROAS > 0 ? reqROAS : 0);

        const elBaselinePUR = document.getElementById('outBaselinePUR');
        if (elBaselinePUR) elBaselinePUR.innerText = formatNum(baselinePUR * 100) + '%';

        // 2) Profit Target Funnel Math
        const targetCPP = beCPP - targetAmt;
        const targetCPVC = targetCPP * purPct;
        const targetCPATC = targetCPP * (purPct / atcPct);
        const targetCPIC = targetCPP * (purPct / coPct);
        const targetROAS = targetCPP > 0 ? (aov / targetCPP) : 0;

        document.getElementById('outProjCPP').innerHTML = curSVG + formatNum(targetCPP > 0 ? targetCPP : 0);
        document.getElementById('outProjCPIC').innerHTML = curSVG + formatNum(targetCPIC > 0 ? targetCPIC : 0);
        document.getElementById('outProjCPATC').innerHTML = curSVG + formatNum(targetCPATC > 0 ? targetCPATC : 0);
        document.getElementById('outProjCPC').innerHTML = curSVG + formatNum(targetCPVC > 0 ? targetCPVC : 0);
        document.getElementById('outProjROAS').innerText = formatNum(targetROAS > 0 ? targetROAS : 0);
    };

    const attachEvt = (el, key) => {
        el.oninput = (e) => {
            if (!targetCard.adsMetrics) targetCard.adsMetrics = {};
            targetCard.adsMetrics[key] = parseFloat(e.target.value) || 0;
            saveState();
            hydrateView();
        };
    };

    attachEvt(iAOV, 'calcAOV');
    attachEvt(iFees, 'calcFees');
    attachEvt(iCOGS, 'calcCOGS');
    attachEvt(iTarget, 'calcTarget');
    attachEvt(iATC, 'calcATC');
    attachEvt(iCO, 'calcCO');
    attachEvt(iPUR, 'calcPUR');

    hydrateView();

    const modal = document.getElementById('adsCalculatorModal');
    modal.classList.add('active');
    
    document.getElementById('closeAdsCalculatorModalBtn').onclick = () => {
        modal.classList.remove('active');
    };
    if(modal) modal.onclick = (e) => {
        if (e.target === modal) modal.classList.remove('active');
    };
}

let activePipedriveDealId = null;

function openPipedriveActionModal(cardId, listId) {
    const activeBoard = boards.find(b => b.id === activeBoardId);
    if (!activeBoard || activeBoard.type !== 'kanban') return;
    
    const list = activeBoard.lists.find(l => l.id === listId);
    if (!list) return;
    
    const card = list.cards.find(c => c.id === cardId);
    if (!card) return;
    
    // Bypass isPipedrive check entirely since we support MoneySmelling cards
    activePipedriveDealId = String(card.id).startsWith('pd_') ? String(card.id).replace('pd_', '') : String(card.id);
    window.activePipedriveCardId = card.id; // Store full card ID
    window.activePipedriveListId = list.id;
    
    const modal = document.getElementById('pipedriveActionModal');
    const titleEl = document.getElementById('pipedriveActionDealTitleInput');
    const lostReasonContainer = document.getElementById('pipedriveActionLostReasonContainer');
    const lostReasonInput = document.getElementById('pipedriveActionLostReasonInput');
    const primaryBtns = document.getElementById('pipedriveActionPrimaryBtns');
    const deleteBtn = document.getElementById('pipedriveActionDeleteBtn');
    const deleteBtnContainer = deleteBtn ? deleteBtn.parentElement : null;
    const deleteConfirmContainer = document.getElementById('pipedriveActionDeleteConfirmContainer');
    
    if (titleEl) titleEl.value = card.title;
    
    const noteContainer = document.getElementById('pipedriveActionNoteContainer');
    const noteInput = document.getElementById('pipedriveActionNoteInput');
    const noteStatus = document.getElementById('pipedriveActionNoteStatus');
    
    if (noteContainer) {
        if (card.isPipedrive && activeBoard.pipedriveNoteFieldKey) {
            noteContainer.style.display = 'block';
            if (noteInput) {
                noteInput.value = card.pipedriveData && card.pipedriveData[activeBoard.pipedriveNoteFieldKey] !== undefined ? card.pipedriveData[activeBoard.pipedriveNoteFieldKey] : '';
            }
            if (noteStatus) noteStatus.innerText = '';
        } else {
            noteContainer.style.display = 'none';
        }
    }
    
    const editValueInput = document.getElementById('pipedriveEditDealValueInput');
    if (editValueInput) {
        if (card.isPipedrive) {
            editValueInput.value = card.pipedriveData && card.pipedriveData.value !== undefined && card.pipedriveData.value !== null ? card.pipedriveData.value : '';
        } else {
            editValueInput.value = card.dealValue !== undefined && card.dealValue !== null ? card.dealValue : '';
        }
    }
    
    const editPhoneInput = document.getElementById('pipedriveEditPhoneInput');
    if (editPhoneInput) {
        if (card.whatsappPhone) {
            editPhoneInput.value = card.whatsappPhone;
        } else if (card.isPipedrive && activeBoard.pipedriveWhatsappFieldKey && card.pipedriveData) {
            editPhoneInput.value = card.pipedriveData[activeBoard.pipedriveWhatsappFieldKey] || '';
        } else {
            editPhoneInput.value = '';
        }
    }
    
    if (lostReasonContainer) lostReasonContainer.style.display = 'none';
    if (primaryBtns) primaryBtns.style.display = card.isPipedrive ? 'flex' : 'none'; // Hide Won/Lost for local cards
    if (lostReasonInput) lostReasonInput.value = '';
    
    if (deleteConfirmContainer) deleteConfirmContainer.style.display = 'none';
    if (deleteBtnContainer) deleteBtnContainer.style.display = 'flex';
    
    // Services Checklist Logic
    const servicesContainer = document.getElementById('localServicesChecklistContainer');
    const servicesItemsDiv = document.getElementById('servicesChecklistItems');
    const newServiceInput = document.getElementById('newServiceInput');
    const addNewServiceBtn = document.getElementById('addNewServiceBtn');
    
    if (servicesContainer && servicesItemsDiv) {
        // We will show it for both Pipedrive and Local cards to allow maximal flexibility, or you can restrict `card.isPipedrive`. Setup requires empty arrays if undefined.
        if (!card.services) {
            card.services = [];
        }
        
        const renderChecklist = () => {
            servicesItemsDiv.innerHTML = '';
            if (card.services.length === 0) {
                servicesItemsDiv.innerHTML = '<span style="font-size: 13px; color: #5e6c84; font-style: italic;">No services added yet. Add one below.</span>';
            } else {
                card.services.forEach((serviceObj, idx) => {
                    const row = document.createElement('div');
                    row.style.display = 'flex';
                    row.style.alignItems = 'center';
                    row.style.gap = '10px';
                    row.style.background = '#f4f5f7';
                    row.style.padding = '8px 12px';
                    row.style.borderRadius = '6px';
                    
                    const cb = document.createElement('input');
                    cb.type = 'checkbox';
                    cb.checked = serviceObj.checked;
                    cb.style.width = '16px';
                    cb.style.height = '16px';
                    cb.style.cursor = 'pointer';
                    cb.onchange = () => {
                        card.services[idx].checked = cb.checked;
                        saveState();
                        render();
                    };
                    
                    const label = document.createElement('span');
                    label.style.flex = '1';
                    label.style.fontSize = '14px';
                    label.style.color = serviceObj.checked ? '#5e6c84' : '#172b4d';
                    label.style.textDecoration = serviceObj.checked ? 'line-through' : 'none';
                    label.style.transition = 'all 0.2s';
                    label.innerText = serviceObj.name;
                    
                    const delBtn = document.createElement('button');
                    delBtn.innerHTML = '×';
                    delBtn.style.background = 'transparent';
                    delBtn.style.border = 'none';
                    delBtn.style.color = '#ae2e24';
                    delBtn.style.fontSize = '18px';
                    delBtn.style.fontWeight = 'bold';
                    delBtn.style.cursor = 'pointer';
                    delBtn.style.padding = '0 4px';
                    if(delBtn) delBtn.onclick = () => {
                        card.services.splice(idx, 1);
                        saveState();
                        render();
                        renderChecklist();
                    };
                    
                    row.appendChild(cb);
                    row.appendChild(label);
                    row.appendChild(delBtn);
                    servicesItemsDiv.appendChild(row);
                });
            }
        };
        
        renderChecklist();
        
        if (addNewServiceBtn && newServiceInput) {
            if(addNewServiceBtn) addNewServiceBtn.onclick = () => {
                const val = newServiceInput.value.trim();
                if (val) {
                    card.services.push({ name: val, checked: false });
                    newServiceInput.value = '';
                    saveState();
                    render();
                    renderChecklist();
                }
            };
            
            // Allow pressing Enter
            newServiceInput.onkeypress = (e) => {
                if (e.key === 'Enter') {
                    addNewServiceBtn.click();
                }
            };
        }
    }
    
    modal.classList.add('active');
}

function setPipedriveColor(color) {
    if (!activePipedriveDealId || !activeBoardId) return;
    const activeBoard = boards.find(b => b.id === activeBoardId);
    if (!activeBoard || !activeBoard.telemetry) return;
    
    const virtualId = "pd_" + activePipedriveDealId;
    if (!activeBoard.telemetry[virtualId]) {
        activeBoard.telemetry[virtualId] = {};
    }
    
    activeBoard.telemetry[virtualId].color = color;
    saveState();
    
    activeBoard.lists.forEach(l => {
        l.cards.forEach(c => {
            if(String(c.id) === String(virtualId)) c.color = color;
        });
    });
    
    render();
    document.getElementById('pipedriveActionModal').classList.remove('active');
}

const pipedriveActionColorRedBtn = document.getElementById('pipedriveActionColorRedBtn');
if (pipedriveActionColorRedBtn) if(pipedriveActionColorRedBtn) pipedriveActionColorRedBtn.onclick = () => setPipedriveColor('red');

const pipedriveActionColorGreenBtn = document.getElementById('pipedriveActionColorGreenBtn');
if (pipedriveActionColorGreenBtn) if(pipedriveActionColorGreenBtn) pipedriveActionColorGreenBtn.onclick = () => setPipedriveColor('green');

const pipedriveActionColorClearBtn = document.getElementById('pipedriveActionColorClearBtn');
if (pipedriveActionColorClearBtn) if(pipedriveActionColorClearBtn) pipedriveActionColorClearBtn.onclick = () => setPipedriveColor(null);

const closePipedriveActionModalBtn = document.getElementById('closePipedriveActionModalBtn');
if (closePipedriveActionModalBtn) {
    if(closePipedriveActionModalBtn) closePipedriveActionModalBtn.onclick = () => {
        document.getElementById('pipedriveActionModal').classList.remove('active');
    };
}

const pipedriveActionDealTitleInput = document.getElementById('pipedriveActionDealTitleInput');
if (pipedriveActionDealTitleInput) {
    let originalTitle = '';
    
    pipedriveActionDealTitleInput.onfocus = () => {
        originalTitle = pipedriveActionDealTitleInput.value;
    };
    
    pipedriveActionDealTitleInput.onblur = async () => {
        const newVal = pipedriveActionDealTitleInput.value.trim();
        if (newVal === '' || newVal === originalTitle || !activePipedriveDealId || !activeBoardId) {
            pipedriveActionDealTitleInput.value = originalTitle;
            return; 
        }
        
        pipedriveActionDealTitleInput.disabled = true;
        const previousColor = pipedriveActionDealTitleInput.style.color;
        pipedriveActionDealTitleInput.style.color = '#7a869a';
        
        try {
            const activeBoard = boards.find(b => b.id === activeBoardId);
            let foundCard = null;
            if (activeBoard) {
                for (let l of activeBoard.lists) {
                    foundCard = l.cards.find(c => c.id === window.activePipedriveCardId);
                    if (foundCard) break;
                }
            }
            
            if (foundCard && !foundCard.isPipedrive) {
                foundCard.title = newVal;
                originalTitle = newVal;
                showToast("Card title updated!");
                saveState();
                render();
            } else {
                const res = await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/deals/${activePipedriveDealId}?api_token=${pipedriveToken}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ title: newVal })
                });
                
                if (res.ok) {
                    originalTitle = newVal;
                    showToast("Deal title updated!");
                    
                    if (foundCard) {
                        foundCard.title = newVal;
                        if (foundCard.pipedriveData) foundCard.pipedriveData.title = newVal;
                        saveState();
                        render();
                    }
                    syncPipedrive();
                } else {
                    throw new Error("Failed to update deal title in Pipedrive");
                }
            }
        } catch(e) {
            showToast("Failed to update deal title.");
            pipedriveActionDealTitleInput.value = originalTitle;
        } finally {
            pipedriveActionDealTitleInput.disabled = false;
            pipedriveActionDealTitleInput.style.color = previousColor;
        }
    };
    
    pipedriveActionDealTitleInput.onkeydown = (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            pipedriveActionDealTitleInput.blur();
        } else if (e.key === 'Escape') {
            pipedriveActionDealTitleInput.value = originalTitle;
            pipedriveActionDealTitleInput.blur();
        }
    };
}

const pipedriveActionNoteInput = document.getElementById('pipedriveActionNoteInput');
if (pipedriveActionNoteInput) {
    let originalNote = '';
    const noteStatus = document.getElementById('pipedriveActionNoteStatus');
    
    pipedriveActionNoteInput.onfocus = () => {
        originalNote = pipedriveActionNoteInput.value;
        if (noteStatus) noteStatus.innerText = '';
    };
    
    pipedriveActionNoteInput.onblur = async () => {
        const newVal = pipedriveActionNoteInput.value;
        if (newVal === originalNote || !activePipedriveDealId || !activeBoardId) {
            return; 
        }
        
        const activeBoard = boards.find(b => b.id === activeBoardId);
        if (!activeBoard || !activeBoard.pipedriveNoteFieldKey) return;
        
        pipedriveActionNoteInput.disabled = true;
        
        if (noteStatus) {
            noteStatus.innerText = 'Syncing note to Pipedrive...';
            noteStatus.style.color = '#5e6c84';
        }
        
        try {
            let foundCard = null;
            for (let l of activeBoard.lists) {
                foundCard = l.cards.find(c => c.id === window.activePipedriveCardId);
                if (foundCard) break;
            }
            
            const payload = {};
            payload[activeBoard.pipedriveNoteFieldKey] = newVal;
            
            const res = await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/deals/${activePipedriveDealId}?api_token=${pipedriveToken}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            
            if (!res.ok) throw new Error("Failed to update note in Pipedrive");
            
            if (foundCard) {
                if (!foundCard.pipedriveData) foundCard.pipedriveData = {};
                foundCard.pipedriveData[activeBoard.pipedriveNoteFieldKey] = newVal;
            }
            
            originalNote = newVal;
            
            if (noteStatus) {
                noteStatus.innerText = 'Note saved successfully!';
                noteStatus.style.color = '#1f822b';
                setTimeout(() => { if (noteStatus.innerText === 'Note saved successfully!') noteStatus.innerText = ''; }, 3000);
            }
            
            saveState();
            syncPipedrive();
        } catch(e) {
            showToast("Failed to update note.");
            pipedriveActionNoteInput.value = originalNote;
            if (noteStatus) {
                noteStatus.innerText = 'Failed to save note.';
                noteStatus.style.color = '#ae2e24';
            }
        } finally {
            pipedriveActionNoteInput.disabled = false;
        }
    };
}

const pipedriveEditPhoneSaveBtn = document.getElementById('pipedriveEditPhoneSaveBtn');
if (pipedriveEditPhoneSaveBtn) {
    pipedriveEditPhoneSaveBtn.onclick = async () => {
        if (!activePipedriveDealId || !activeBoardId) return;
        const phoneInput = document.getElementById('pipedriveEditPhoneInput');
        if (!phoneInput) return;
        let newVal = phoneInput.value.trim();
        
        if (newVal) {
            let cleanNum = newVal.replace(/[^\d+]/g, '');
            if (cleanNum && !cleanNum.startsWith('+')) {
                cleanNum = '+' + cleanNum;
            }
            if (cleanNum) {
                newVal = `https://wa.me/${cleanNum}`;
                phoneInput.value = newVal; // Update input field to show the formatted link
            }
        }

        try {
            const originalBtnHtml = pipedriveEditPhoneSaveBtn.innerHTML;
            pipedriveEditPhoneSaveBtn.innerHTML = 'Saving...';
            pipedriveEditPhoneSaveBtn.disabled = true;

            const activeBoard = boards.find(b => b.id === activeBoardId);
            let foundCard = null;
            if (activeBoard) {
                for (let l of activeBoard.lists) {
                    foundCard = l.cards.find(c => c.id === window.activePipedriveCardId);
                    if (foundCard) break;
                }
            }

            if (foundCard && !foundCard.isPipedrive) {
                foundCard.whatsappPhone = newVal;
                showToast("WhatsApp Number updated!");
                saveState();
                render();
            } else if (foundCard && foundCard.isPipedrive && activeBoard.pipedriveWhatsappFieldKey) {
                // If it's a Pipedrive card, update pipedrive
                const payload = {};
                payload[activeBoard.pipedriveWhatsappFieldKey] = newVal;
                const res = await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/deals/${activePipedriveDealId}?api_token=${pipedriveToken}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });

                if (res.ok) {
                    if (!foundCard.pipedriveData) foundCard.pipedriveData = {};
                    foundCard.pipedriveData[activeBoard.pipedriveWhatsappFieldKey] = newVal;
                    // Also store locally for fallback
                    foundCard.whatsappPhone = newVal;
                    showToast("WhatsApp Number updated in Pipedrive!");
                    saveState();
                    render();
                    syncPipedrive();
                } else {
                    throw new Error("Failed to update WhatsApp number in Pipedrive");
                }
            } else if (foundCard) {
                // Fallback for Pipedrive without WA field mapped
                foundCard.whatsappPhone = newVal;
                showToast("WhatsApp Number saved locally!");
                saveState();
                render();
            }

            setTimeout(() => {
                pipedriveEditPhoneSaveBtn.innerHTML = originalBtnHtml;
                pipedriveEditPhoneSaveBtn.disabled = false;
            }, 500);
        } catch (e) {
            console.error(e);
            showToast("Error updating WhatsApp number");
            pipedriveEditPhoneSaveBtn.innerHTML = 'Save';
            pipedriveEditPhoneSaveBtn.disabled = false;
        }
    };
}

const pipedriveEditDealValueSaveBtn = document.getElementById('pipedriveEditDealValueSaveBtn');
if (pipedriveEditDealValueSaveBtn) {
    if(pipedriveEditDealValueSaveBtn) pipedriveEditDealValueSaveBtn.onclick = async () => {
        if (!activePipedriveDealId || !activeBoardId) return;
        const valInput = document.getElementById('pipedriveEditDealValueInput');
        if (!valInput) return;
        const newVal = valInput.value;
        if (newVal === '') return;

        try {
            pipedriveEditDealValueSaveBtn.innerHTML = 'Saving...';
            pipedriveEditDealValueSaveBtn.disabled = true;

            const activeBoard = boards.find(b => b.id === activeBoardId);
            let foundCard = null;
            if (activeBoard) {
                for (let l of activeBoard.lists) {
                    foundCard = l.cards.find(c => c.id === window.activePipedriveCardId);
                    if (foundCard) break;
                }
            }

            if (foundCard && !foundCard.isPipedrive) {
                foundCard.dealValue = Number(newVal);
                showToast("Card Value updated!");
                document.getElementById('pipedriveActionModal').classList.remove('active');
                saveState();
                render();
            } else {
                const res = await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/deals/${activePipedriveDealId}?api_token=${pipedriveToken}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ value: Number(newVal) })
                });

                if (res.ok) {
                    showToast("Deal Value updated!");
                    document.getElementById('pipedriveActionModal').classList.remove('active');
                    
                    if (foundCard) {
                        foundCard.pipedriveData.value = Number(newVal);
                        saveState();
                        render();
                    }

                    syncPipedrive();
                } else {
                    throw new Error("Failed to update deal value in Pipedrive");
                }
            }
        } catch(e) {
            showToast("Error updating deal value");
        } finally {
            pipedriveEditDealValueSaveBtn.innerHTML = 'Save';
            pipedriveEditDealValueSaveBtn.disabled = false;
        }
    };
}

const pipedriveActionWonBtn = document.getElementById('pipedriveActionWonBtn');
if (pipedriveActionWonBtn) {
    if(pipedriveActionWonBtn) pipedriveActionWonBtn.onclick = async () => {
        if (!activePipedriveDealId || !activeBoardId) return;
        
        try {
            pipedriveActionWonBtn.innerHTML = 'Syncing...';
            pipedriveActionWonBtn.disabled = true;
            
            const res = await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/deals/${activePipedriveDealId}?api_token=${pipedriveToken}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'won' })
            });
            
            if (res.ok) {
                showToast("Deal Marked as Won!");
                document.getElementById('pipedriveActionModal').classList.remove('active');
                
                // Duplicate into New Clients
                const b = boards.find(bd => bd.id === activeBoardId);
                if (b) {
                    let sourceList = null;
                    let theDeal = null;
                    for (let l of b.lists) {
                        theDeal = l.cards.find(c => c.id === window.activePipedriveCardId);
                        if (theDeal) {
                            sourceList = l;
                            break;
                        }
                    }
                    if (theDeal) {
                        let targetLists = [];
                        if (b.connections) {
                            targetLists = b.connections.filter(conn => conn.source === sourceList.id).map(conn => b.lists.find(l => l.id === conn.target)).filter(l => l && l.isNewClients);
                        }
                        if (targetLists.length === 0) targetLists = b.lists.filter(l => l.isNewClients);
                        
                        if (targetLists.length > 0) {
                            const newClientsList = targetLists[0];
                            if (!newClientsList.cards) newClientsList.cards = [];
                            
                            const extractedTitle = theDeal.pipedriveData ? (theDeal.pipedriveData.person_id_name || theDeal.pipedriveData.title || theDeal.title) : theDeal.title;
                            
                            newClientsList.cards.push({
                                id: Date.now().toString() + Math.random().toString(36).substr(2, 5),
                                title: extractedTitle,
                                dueDate: null,
                                dealValue: theDeal.dealValue || (theDeal.pipedriveData && theDeal.pipedriveData.value ? theDeal.pipedriveData.value : null),
                                serviceChecklist: cloneCardChecklist(theDeal)
                            });
                            saveState();
                            render();
                        }
                    }
                }
                
                syncPipedrive();
            } else {
                throw new Error("Failed");
            }
        } catch(e) {
            showToast("Error updating deal status.");
        } finally {
            pipedriveActionWonBtn.innerHTML = '🏆 Mark Won';
            pipedriveActionWonBtn.disabled = false;
        }
    };
}

const pipedriveActionDuplicateBtn = document.getElementById('pipedriveActionDuplicateBtn');
if (pipedriveActionDuplicateBtn) {
    if(pipedriveActionDuplicateBtn) pipedriveActionDuplicateBtn.onclick = async () => {
        if (!activePipedriveDealId || !activeBoardId) return;
        
        try {
            pipedriveActionDuplicateBtn.innerHTML = '📋 Duplicating...';
            pipedriveActionDuplicateBtn.disabled = true;
            
            const activeBoard = boards.find(b => b.id === activeBoardId);
            let foundCard = null;
            let targetList = null;
            if (activeBoard) {
                for (let l of activeBoard.lists) {
                    foundCard = l.cards.find(c => c.id === window.activePipedriveCardId);
                    if (foundCard) {
                        targetList = l;
                        break;
                    }
                }
            }
            
            if (foundCard && !foundCard.isPipedrive) {
                // Local duplicate (e.g. money smelling or local deal)
                if (activeBoard && targetList) {
                    const newCard = { ...foundCard, id: Date.now().toString() + Math.random().toString(36).substr(2, 5) };
                    newCard.title = foundCard.title + " (Copy)";
                    targetList.cards.push(newCard);
                    saveState();
                    render();
                }
                showToast("Card Duplicated!");
                document.getElementById('pipedriveActionModal').classList.remove('active');
            } else {
                // Pipedrive duplicate
                // we'll try recreating it via POST /v1/deals/{id}/duplicate
                let res = await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/deals/${activePipedriveDealId}/duplicate?api_token=${pipedriveToken}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' }
                });
                
                if (res.ok) {
                    showToast("Deal Duplicated!");
                    document.getElementById('pipedriveActionModal').classList.remove('active');
                    syncPipedrive();
                } else {
                    throw new Error("Failed");
                }
            }
        } catch(e) {
            console.error("Duplicate err", e);
            showToast("Error duplicating deal.");
        } finally {
            pipedriveActionDuplicateBtn.innerHTML = '📋 Duplicate Deal';
            pipedriveActionDuplicateBtn.disabled = false;
        }
    };
}

const pipedriveActionDeleteBtn = document.getElementById('pipedriveActionDeleteBtn');
if (pipedriveActionDeleteBtn) {
    if(pipedriveActionDeleteBtn) pipedriveActionDeleteBtn.onclick = () => {
        document.getElementById('pipedriveActionDeleteConfirmContainer').style.display = 'block';
        document.getElementById('pipedriveActionDeleteBtn').parentElement.style.display = 'none';
    };
}

const pipedriveActionDeleteCancelBtn = document.getElementById('pipedriveActionDeleteCancelBtn');
if (pipedriveActionDeleteCancelBtn) {
    if(pipedriveActionDeleteCancelBtn) pipedriveActionDeleteCancelBtn.onclick = () => {
        document.getElementById('pipedriveActionDeleteConfirmContainer').style.display = 'none';
        document.getElementById('pipedriveActionDeleteBtn').parentElement.style.display = 'flex';
    };
}

const pipedriveActionDeleteConfirmBtn = document.getElementById('pipedriveActionDeleteConfirmBtn');
if (pipedriveActionDeleteConfirmBtn) {
    if(pipedriveActionDeleteConfirmBtn) pipedriveActionDeleteConfirmBtn.onclick = async () => {
        if (!activePipedriveDealId || !activeBoardId) return;
        
        try {
            pipedriveActionDeleteConfirmBtn.innerHTML = 'Deleting...';
            pipedriveActionDeleteConfirmBtn.disabled = true;
            document.getElementById('pipedriveActionDeleteCancelBtn').disabled = true;
            
            const activeBoard = boards.find(b => b.id === activeBoardId);
            let foundCard = null;
            if (activeBoard) {
                for (let l of activeBoard.lists) {
                    foundCard = l.cards.find(c => c.id === window.activePipedriveCardId);
                    if (foundCard) break;
                }
            }
            
            if (foundCard && !foundCard.isPipedrive) {
                if (activeBoard) {
                    activeBoard.lists.forEach(l => {
                        if (l.cards) l.cards = l.cards.filter(c => c.id !== window.activePipedriveCardId);
                    });
                    saveState();
                    render();
                }
                showToast("Card Deleted!");
                document.getElementById('pipedriveActionModal').classList.remove('active');
            } else {
                const res = await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/deals/${activePipedriveDealId}?api_token=${pipedriveToken}`, {
                    method: 'DELETE',
                    headers: { 'Content-Type': 'application/json' }
                });
                
                if (res.ok) {
                    showToast("Deal Deleted!");
                    document.getElementById('pipedriveActionModal').classList.remove('active');
                    
                    // Remove locally to feel instant
                    if (activeBoard) {
                        activeBoard.lists.forEach(l => {
                            if (l.cards) {
                                l.cards = l.cards.filter(c => c.id !== `pd_${activePipedriveDealId}` && c.pipedriveData?.id != activePipedriveDealId);
                            }
                        });
                        saveState();
                        render();
                    }
                    
                    syncPipedrive();
                } else {
                    throw new Error("Failed to delete deal from Pipedrive");
                }
            }
        } catch(e) {
            showToast("Error deleting deal.");
        } finally {
            pipedriveActionDeleteConfirmBtn.innerHTML = 'Yes, Delete It';
            pipedriveActionDeleteConfirmBtn.disabled = false;
            document.getElementById('pipedriveActionDeleteCancelBtn').disabled = false;
        }
    };
}

const pipedriveActionLostBtn = document.getElementById('pipedriveActionLostBtn');
if (pipedriveActionLostBtn) {
    if(pipedriveActionLostBtn) pipedriveActionLostBtn.onclick = () => {
        document.getElementById('pipedriveActionPrimaryBtns').style.display = 'none';
        document.getElementById('pipedriveActionLostReasonContainer').style.display = 'block';
        document.getElementById('pipedriveActionLostReasonInput').focus();
    };
}

const pipedriveActionCancelLostBtn = document.getElementById('pipedriveActionCancelLostBtn');
if (pipedriveActionCancelLostBtn) {
    if(pipedriveActionCancelLostBtn) pipedriveActionCancelLostBtn.onclick = () => {
        document.getElementById('pipedriveActionLostReasonContainer').style.display = 'none';
        document.getElementById('pipedriveActionPrimaryBtns').style.display = 'flex';
    };
}

const pipedriveActionTemplateDropshippingBtn = document.getElementById('pipedriveActionTemplateDropshippingBtn');
if (pipedriveActionTemplateDropshippingBtn) {
    if(pipedriveActionTemplateDropshippingBtn) pipedriveActionTemplateDropshippingBtn.onclick = () => {
        const input = document.getElementById('pipedriveActionLostReasonInput');
        if (input) {
            input.value = "Dropshipping";
            input.focus();
        }
    };
}

const pipedriveActionTemplateNoResponseBtn = document.getElementById('pipedriveActionTemplateNoResponseBtn');
if (pipedriveActionTemplateNoResponseBtn) {
    if(pipedriveActionTemplateNoResponseBtn) pipedriveActionTemplateNoResponseBtn.onclick = () => {
        const input = document.getElementById('pipedriveActionLostReasonInput');
        if (input) {
            input.value = "No Response";
            input.focus();
        }
    };
}

const pipedriveActionSubmitLostBtn = document.getElementById('pipedriveActionSubmitLostBtn');
if (pipedriveActionSubmitLostBtn) {
    if(pipedriveActionSubmitLostBtn) pipedriveActionSubmitLostBtn.onclick = async () => {
        if (!activePipedriveDealId || !activeBoardId) return;
        const reason = document.getElementById('pipedriveActionLostReasonInput').value.trim();
        
        try {
            pipedriveActionSubmitLostBtn.innerHTML = 'Syncing...';
            pipedriveActionSubmitLostBtn.disabled = true;
            
            const res = await fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/deals/${activePipedriveDealId}?api_token=${pipedriveToken}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'lost', lost_reason: reason })
            });
            
            if (res.ok) {
                showToast("Deal Marked as Lost!");
                document.getElementById('pipedriveActionModal').classList.remove('active');
                syncPipedrive();
            } else {
                throw new Error("Failed");
            }
        } catch(e) {
            showToast("Error updating deal status.");
        } finally {
            pipedriveActionSubmitLostBtn.innerHTML = 'Confirm Loss to Pipedrive';
            pipedriveActionSubmitLostBtn.disabled = false;
        }
    };
}

if(closeTimerModal) closeTimerModal.onclick = () => { timerModal.classList.remove('active'); activeCardId = null; activeTargetListId = null; };

if(saveTimerBtn) saveTimerBtn.onclick = () => {
    if (!activeCardId) return;
    const d = parseInt(inputDays.value) || 0;
    const h = parseInt(inputHours.value) || 0;
    const m = parseInt(inputMins.value) || 0;

    let dueDate = null;
    if (d > 0 || h > 0 || m > 0) {
        const ms = (d * 86400000) + (h * 3600000) + (m * 60000);
        dueDate = new Date(Date.now() + ms).toISOString();
    }

    const activeBoard = boards.find(b => b.id === activeBoardId);
    if(activeBoard.type === 'timer') {
        const card = activeBoard.cards.find(c => c.id === activeCardId);
        card.dueDate = dueDate;
        
        const emailInput = document.getElementById('editCardEmail');
        const passwordInput = document.getElementById('editCardPassword');
        if (emailInput && emailInput.value.trim() !== '') card.title = emailInput.value.trim();
        if (passwordInput) card.password = passwordInput.value.trim();

        saveState();
        render();
        timerModal.classList.remove('active');
        showToast("Timer saved!");
    }
};

const copyEmailBtn = document.getElementById('copyEmailBtn');
if (copyEmailBtn) {
    copyEmailBtn.onclick = () => {
        const emailInput = document.getElementById('editCardEmail');
        if (emailInput && emailInput.value) {
            navigator.clipboard.writeText(emailInput.value.trim());
            showToast("Email copied!");
        }
    };
}

const copyPasswordBtn = document.getElementById('copyPasswordBtn');
if (copyPasswordBtn) {
    copyPasswordBtn.onclick = () => {
        const passwordInput = document.getElementById('editCardPassword');
        if (passwordInput && passwordInput.value) {
            navigator.clipboard.writeText(passwordInput.value.trim());
            showToast("Password copied!");
        }
    };
}

if(removeTimerBtn) removeTimerBtn.onclick = () => {
    if (!activeCardId) return;
    const activeBoard = boards.find(b => b.id === activeBoardId);
    if(activeBoard.type === 'timer') {
        const card = activeBoard.cards.find(c => c.id === activeCardId);
        if(card.dueDate) {
            card.dueDate = null;
            saveState();
            render();
            showToast("Timer removed");
        }
    }
    timerModal.classList.remove('active');
};

if(deleteCardBtn) deleteCardBtn.onclick = () => {
    if (!activeCardId) return;
    
    if (!deleteCardBtn.classList.contains('confirm-state')) {
        deleteCardBtn.classList.add('confirm-state');
        deleteCardBtn.textContent = 'Click to confirm';
        deleteConfirmTimeout = setTimeout(() => {
            deleteCardBtn.classList.remove('confirm-state');
            deleteCardBtn.textContent = 'Delete Account';
        }, 3000);
        return;
    }

    clearTimeout(deleteConfirmTimeout);
    const activeBoard = boards.find(b => b.id === activeBoardId);
    if (activeBoard.type === 'kanban') {
        const list = activeBoard.lists.find(l => l.id === activeTargetListId);
        if (list) {
            list.cards = list.cards.filter(c => c.id !== activeCardId);
        }
    } else {
        activeBoard.cards = activeBoard.cards.filter(c => c.id !== activeCardId);
    }
    
    saveState();
    render();
    timerModal.classList.remove('active');
    showToast(activeBoard.type === 'kanban' ? "Card deleted" : "Account deleted");
    
    deleteCardBtn.classList.remove('confirm-state');
    deleteCardBtn.textContent = 'Delete Account';
};

let syncInterval = null;
let trelloRateLimitUntil = 0;

async function syncTrello() {
    if (document.hidden) return;
    const isHoveringCard = !!document.querySelector('.card:hover, .trello-task-card:hover, .kanban-card:hover');
    if (isGlobalDragging || isHoveringCard) return;
    if (!trelloKey || !trelloToken) return;
    if (Date.now() < trelloRateLimitUntil) {
        return;
    }
    const curBoard = boards.find(b => b.id === activeBoardId);
    if (!curBoard) return;
    
    const mappedLists = curBoard.lists.filter(l => l.trelloListId || l.trelloTasksListId || l.trelloTasks2ListId);
    if (mappedLists.length === 0) return;
    
    const mappedListIds = mappedLists.map(l => l.trelloListId).filter(Boolean);
    const mappedTasksIds = mappedLists.map(l => l.trelloTasksListId).filter(Boolean);
    const mappedTasks2Ids = mappedLists.map(l => l.trelloTasks2ListId).filter(Boolean);
    const uniqueBoardIds = new Set();
    
    mappedLists.forEach(l => {
        if (l.trelloBoardId) uniqueBoardIds.add(l.trelloBoardId);
        else if (l.trelloTasksBoardId) uniqueBoardIds.add(l.trelloTasksBoardId);
        else if (l.trelloTasks2BoardId) uniqueBoardIds.add(l.trelloTasks2BoardId);
        else if (curBoard.trelloBoardId) uniqueBoardIds.add(curBoard.trelloBoardId);
    });
    
    if (uniqueBoardIds.size === 0) return;
    
    try {
        const promises = [];
        Array.from(uniqueBoardIds).forEach(boardId => {
            promises.push(fetch(`https://api.trello.com/1/boards/${boardId}/cards?fields=name,desc,idList,pos,labels&key=${trelloKey}&token=${trelloToken}`));
            promises.push(fetch(`https://api.trello.com/1/boards/${boardId}/lists?fields=name,pos&key=${trelloKey}&token=${trelloToken}`));
        });
        
        const responses = await Promise.all(promises);
        let hitRateLimit = false;

        for (const res of responses) {
            if (res.status === 429) {
                hitRateLimit = true;
            } else if (!res.ok) {
                return; // Ignore failed requests and skip sync loop
            }
        }

        if (hitRateLimit) {
            trelloRateLimitUntil = Date.now() + 5 * 60 * 1000;
            showToast("Trello API limit reached. Pausing sync for 5 minutes.");
            return;
        }
        
        const dataPayloads = await Promise.all(responses.map(res => res.json()));
        
        let allTrelloCards = [];
        let allTrelloLists = [];
        for (let i = 0; i < dataPayloads.length; i += 2) {
            allTrelloCards = allTrelloCards.concat(dataPayloads[i]);
            const listsPayload = dataPayloads[i + 1];
            listsPayload.forEach((tList) => {
                curBoard.lists.forEach(l => {
                    if (l.trelloListId === tList.id || l.trelloTasksListId === tList.id || l.trelloTasks2ListId === tList.id) {
                        l.trelloListPos = tList.pos;
                    }
                });
            });
            allTrelloLists = allTrelloLists.concat(listsPayload);
        }
        
        if (!curBoard.telemetry) curBoard.telemetry = {};
        let needsRender = false;
        
        const oldStateStr = JSON.stringify(curBoard.lists.map(l => l.cards.filter(c => c.isTrello || c.isTrelloTask || c.isTrelloTask2)));
        const colorMemory = {};
        const adsMetricsMemory = {};
        const pinnedMemory = {};
        const agentWebsiteMemory = {};
        const existingTrelloTasks = [];
        const existingTrelloTasks2 = [];
        curBoard.lists.forEach(l => {
            l.cards.forEach(c => {
                if (c.color && (c.isTrello || c.isTrelloTask || c.isTrelloTask2)) {
                    colorMemory[c.id] = c.color;
                }
                if (c.adsMetrics && (c.isTrello || c.isTrelloTask || c.isTrelloTask2)) {
                    adsMetricsMemory[c.id] = c.adsMetrics;
                }
                if (c.isPinned && (c.isTrello || c.isTrelloTask || c.isTrelloTask2)) {
                    pinnedMemory[c.id] = c.isPinned;
                }
                if (c.agentWebsite && (c.isTrello || c.isTrelloTask || c.isTrelloTask2)) {
                    agentWebsiteMemory[c.id] = c.agentWebsite;
                }
                if (c.isTrelloTask) {
                    existingTrelloTasks.push({ card: JSON.parse(JSON.stringify(c)), listId: l.id });
                }
                if (c.isTrelloTask2) {
                    existingTrelloTasks2.push({ card: JSON.parse(JSON.stringify(c)), listId: l.id });
                }
            });
            l.cards = l.cards.filter(c => !c.isTrello && !c.isTrelloTask && !c.isTrelloTask2);
        });
        
        allTrelloCards.forEach(tCard => {
            const isTrackerMatched = mappedListIds.includes(tCard.idList);
            const isTasksMatched = mappedTasksIds.includes(tCard.idList);
            const isTasks2Matched = mappedTasks2Ids.includes(tCard.idList);
            
            if (!isTrackerMatched && !isTasksMatched && !isTasks2Matched) return;
            
            let record = null;
            if (isTrackerMatched) {
                record = curBoard.telemetry[tCard.id];
                if (!record) {
                    record = { 
                        listId: tCard.idList, 
                        startTime: Date.now(),
                        history: []
                    };
                    curBoard.telemetry[tCard.id] = record;
                    needsRender = true;
                } else if (record.listId !== tCard.idList) {
                    if (!record.history) record.history = [];
                    const elapsedMs = Date.now() - record.startTime;
                    
                    const oldList = curBoard.lists.find(l => l.trelloListId === record.listId);
                    const oldListName = oldList ? oldList.title : "Unknown List";
                    
                    record.history.push({
                        listId: record.listId,
                        listName: oldListName,
                        startTime: record.startTime,
                        endTime: Date.now(),
                        durationMs: elapsedMs
                    });
                    
                    record.listId = tCard.idList;
                    record.startTime = Date.now();
                    needsRender = true;
                }
            }
            
            const targetTrackerLists = curBoard.lists.filter(l => l.trelloListId === tCard.idList);
            targetTrackerLists.forEach(targetList => {
                targetList.cards.push({
                    id: tCard.id,
                    title: tCard.name,
                    pos: tCard.pos,
                    isTrello: true,
                    color: colorMemory[tCard.id],
                    adsMetrics: adsMetricsMemory[tCard.id],
                    isPinned: pinnedMemory[tCard.id],
                    agentWebsite: agentWebsiteMemory[tCard.id],
                    labels: tCard.labels,
                    startTime: record ? record.startTime : Date.now()
                });
            });
            
            const targetTasksLists = curBoard.lists.filter(l => l.trelloTasksListId === tCard.idList);
            targetTasksLists.forEach(targetList => {
                const prevTask = existingTrelloTasks.find(t => t.card.id === tCard.id);
                targetList.cards.push({
                    id: tCard.id,
                    title: tCard.name,
                    pos: tCard.pos,
                    isTrelloTask: true,
                    color: colorMemory[tCard.id],
                    adsMetrics: adsMetricsMemory[tCard.id],
                    isPinned: pinnedMemory[tCard.id],
                    agentWebsite: agentWebsiteMemory[tCard.id],
                    labels: tCard.labels,
                    startTime: prevTask ? prevTask.card.startTime : Date.now()
                });
            });
            const targetTasks2Lists = curBoard.lists.filter(l => l.trelloTasks2ListId === tCard.idList);
            targetTasks2Lists.forEach(targetList => {
                const prevTask = existingTrelloTasks2.find(t => t.card.id === tCard.id);
                targetList.cards.push({
                    id: tCard.id,
                    title: tCard.name,
                    pos: tCard.pos,
                    isTrelloTask2: true,
                    color: colorMemory[tCard.id],
                    adsMetrics: adsMetricsMemory[tCard.id],
                    isPinned: pinnedMemory[tCard.id],
                    agentWebsite: agentWebsiteMemory[tCard.id],
                    labels: tCard.labels,
                    startTime: prevTask ? prevTask.card.startTime : Date.now()
                });
            });
        });
        
        const activeTrelloCardIds = new Set(allTrelloCards.map(t => t.id));
        existingTrelloTasks.forEach(taskObj => {
            if (!activeTrelloCardIds.has(taskObj.card.id)) {
                taskObj.card.isTrelloDeleted = true;
                const parentList = curBoard.lists.find(l => l.id === taskObj.listId);
                if (parentList) {
                    parentList.cards.push(taskObj.card);
                }
            }
        });

        existingTrelloTasks2.forEach(taskObj => {
            if (!activeTrelloCardIds.has(taskObj.card.id)) {
                taskObj.card.isTrelloDeleted = true;
                const parentList = curBoard.lists.find(l => l.id === taskObj.listId);
                if (parentList) {
                    parentList.cards.push(taskObj.card);
                }
            }
        });
        
        const newStateStr = JSON.stringify(curBoard.lists.map(l => l.cards.filter(c => c.isTrello || c.isTrelloTask || c.isTrelloTask2)));
        if (oldStateStr !== newStateStr) {
            needsRender = true;
        }

        if (window.applySmartPacking && window.applySmartPacking(curBoard)) {
            needsRender = true;
        }
        
        if (needsRender) {
            const currentlyDraggingOrHovering = isGlobalDragging || !!document.querySelector('.card:hover, .trello-task-card:hover, .kanban-card:hover');
            if (currentlyDraggingOrHovering) return;
            
            saveState();
            render();
        }
    } catch (e) {
        console.warn("Trello Sync iteration failed");
    }
}

window.applySmartPacking = function(curBoard) {
    let layoutModified = false;
    if (curBoard.connections) {
        const motherListIds = [...new Set(curBoard.connections.map(c => c.source))];
        motherListIds.forEach(sourceId => {
            const sourceList = curBoard.lists.find(l => l.id === sourceId);
            if (!sourceList) return;
            
            const allTargets = [];
            curBoard.connections.forEach(c => {
                if (c.source === sourceId) {
                    const targetList = curBoard.lists.find(l => l.id === c.target && (l.trelloListId || l.trackerType === 'ads'));
                    if (targetList && targetList.cards) {
                        if (targetList.trelloListId && targetList.trackerType !== 'ads' && targetList.trackerType !== 'ads2' && targetList.trackerType !== 'trelloSpeech' && targetList.trackerType !== 'trello3') {
                            delete targetList.isManualLayout; // REVERTED: Restore background squashing mathematical algorithm
                        }
                        const eff = curBoard.sentimentFilters;
                        let listHiddenByFilter = false;
                        
                        // Check if filtering obliterates this list from the canvas 
                        if (eff) {
                            Object.keys(eff).forEach(k => {
                                const lu = k.lastIndexOf('_');
                                const pId = k.substring(0, lu);
                                if (pId !== targetList.id) {
                                    let allD2 = new Set();
                                    const gD2 = (sId) => {
                                        if (!curBoard.connections) return;
                                        curBoard.connections.forEach(cx => {
                                            if (cx.source === sId && !allD2.has(cx.target)) { allD2.add(cx.target); gD2(cx.target); }
                                            // Upstream geometry traversal removed to prevent coordinate reflow ghosting across unrelated branches
                                        });
                                    };
                                    gD2(pId);
                                    if (allD2.has(targetList.id)) {
                                        const pType = k.substring(k.lastIndexOf('_') + 1);
                                        
                                        // Evaluate same rigid type exclusions as the main canvas algorithm
                                        let typeMatches = false;
                                        if (pType === 'trello' && (targetList.trelloTasksListId || targetList.trelloTasks2ListId || targetList.trelloBoardId || targetList.trelloListId) && targetList.trackerType !== 'ads' && targetList.trackerType !== 'ads2' && targetList.trackerType !== 'trelloSpeech' && targetList.trackerType !== 'trello3') {
                                            typeMatches = true;
                                        } else if (pType === 'trello3' && targetList.trackerType === 'trello3') {
                                            typeMatches = true;
                                        } else if (pType === 'trelloSpeech' && targetList.trackerType === 'trelloSpeech') {
                                            typeMatches = true;
                                        } else if (pType === 'ads' && targetList.trackerType === 'ads') {
                                            typeMatches = true;
                                        } else if (pType === 'clientHappiness' && (targetList.isClientHappiness || targetList.isMoneySmelling)) {
                                            typeMatches = true;
                                        }

                                        if (typeMatches) {
                                            const rqColor = eff[k];
                                            const hM = targetList.cards.some(mc => {
                                                const isCHContext = pType === 'clientHappiness';
                                                let cl = 'default';
                                                if (isCHContext) {
                                                    cl = (curBoard.clientHappinessData && curBoard.clientHappinessData[mc.id]) ? curBoard.clientHappinessData[mc.id] : 'default';
                                                } else {
                                                    cl = (curBoard.cardColors && curBoard.cardColors[mc.id]) ? curBoard.cardColors[mc.id] : 'default';
                                                }
                                                return cl === rqColor;
                                            });
                                            if (!hM) listHiddenByFilter = true;
                                        }
                                    }
                                }
                            });
                        }
                        // Baseline check: if a regular Trello tracker list is completely empty, it will be hidden from the canvas by the render() function. (Trello Task lists always remain visible)
                        if (!listHiddenByFilter && targetList.cards && targetList.cards.length === 0 && !targetList.trelloTasksListId && !targetList.trelloTasks2ListId && (targetList.trelloBoardId || targetList.trelloListId) && targetList.trackerType !== 'ads' && targetList.trackerType !== 'ads2' && (!targetList.title || targetList.title.toLowerCase() !== 'me')) {
                            listHiddenByFilter = true;
                        }

                        targetList.isTempHiddenForPacking = listHiddenByFilter;
                        if (listHiddenByFilter) {
                            const dNode = document.querySelector(`.kanban-list[data-id="${targetList.id}"]`);
                            if (dNode) dNode.classList.add('hidden-list');
                        }
                        if (!listHiddenByFilter && !allTargets.some(t => t.list.id === targetList.id)) {
                            allTargets.push({ list: targetList, direction: 'top' });
                        }
                    }
                }
            });
            
            const packTargets = (targets) => {
                const byDirection = {};
                targets.forEach(vt => {
                    if (!byDirection[vt.direction]) byDirection[vt.direction] = [];
                    byDirection[vt.direction].push(vt.list);
                });
                
                Object.keys(byDirection).forEach(dir => {
                    const sortedLists = byDirection[dir];
                    sortedLists.sort((a, b) => {
                        const aPos = typeof a.trelloListPos === 'number' ? a.trelloListPos : 999999;
                        const bPos = typeof b.trelloListPos === 'number' ? b.trelloListPos : 999999;
                        return aPos - bPos;
                    });
                    
                    const spacingX = 380;
                    const totalOffsets = sortedLists.length * spacingX;
                    let startOffsetX = sourceList.x - (totalOffsets / 2) + (spacingX / 2);
                    
                    let maxEstimatedHeight = 400;
                    if (dir === 'top') {
                        maxEstimatedHeight = sortedLists.reduce((m, sl) => Math.max(m, 120 + ((sl.cards||[]).length * 80)), 400);
                    }
                    
                    const alignType = (sourceList.trelloAlignType || 'top');

                    sortedLists.forEach((list, index) => {
                        const isAds = list.trackerType === 'ads' || list.trackerType === 'ads2';
                        const isTs = list.trackerType === 'trelloSpeech';
                        const isT3 = list.trackerType === 'trello3';
                        const offsetX = isAds ? (sourceList.adsOffsetX !== undefined ? sourceList.adsOffsetX : 0) : (isT3 ? (sourceList.trello3OffsetX !== undefined ? sourceList.trello3OffsetX : 800) : (isTs ? (sourceList.trelloSpeechOffsetX !== undefined ? sourceList.trelloSpeechOffsetX : 800) : (sourceList.trelloOffsetX !== undefined ? sourceList.trelloOffsetX : 0)));
                        const spacingY = isAds ? (sourceList.adsSpacingY !== undefined ? sourceList.adsSpacingY : 60) : (isT3 ? (sourceList.trello3SpacingY !== undefined ? sourceList.trello3SpacingY : 60) : (isTs ? (sourceList.trelloSpeechSpacingY !== undefined ? sourceList.trelloSpeechSpacingY : 60) : (sourceList.trelloSpacingY !== undefined ? sourceList.trelloSpacingY : 60)));
                        const baseTypeOffset = isAds ? (sourceList.adsOffsetY !== undefined ? sourceList.adsOffsetY : 0) : (isT3 ? (sourceList.trello3OffsetY !== undefined ? sourceList.trello3OffsetY : 0) : (isTs ? (sourceList.trelloSpeechOffsetY !== undefined ? sourceList.trelloSpeechOffsetY : 0) : (sourceList.trelloOffsetY !== undefined ? sourceList.trelloOffsetY : 0)));
                        
                        let nx = sourceList.x;
                        let ny = sourceList.y;
                        
                        // Fallback math triggered previously because lists don't have id="list-XYZ" HTML properties
                        const domNode = document.querySelector(`.kanban-list[data-id="${list.id}"]`);
                        
                        if (dir === 'top') {
                            nx = startOffsetX + (index * spacingX) + offsetX;
                            if (alignType === 'bottom') {
                                const listHeight = domNode ? domNode.offsetHeight : (120 + ((list.cards||[]).length * 80));
                                ny -= (listHeight + spacingY - baseTypeOffset);
                            } else {
                                ny -= (maxEstimatedHeight + spacingY - baseTypeOffset);
                            }
                        } else if (dir === 'bottom') {
                            ny += (400 + spacingY + baseTypeOffset);
                            nx = startOffsetX + (index * spacingX) + offsetX;
                        } else if (dir === 'left') {
                            ny = sourceList.y + baseTypeOffset;
                            nx = sourceList.x - 400 - spacingY - ((sortedLists.length - 1 - index) * spacingX) + offsetX;
                        } else if (dir === 'right') {
                            ny = sourceList.y + baseTypeOffset;
                            nx = sourceList.x + 400 + spacingY + (index * spacingX) + offsetX;
                        }
                        
                        let collision = true;
                        let loopLimit = 0;
                        while(collision && loopLimit < 5) {
                            const over = curBoard.lists.find(l => {
                                if (l.id === list.id || typeof l.x !== 'number' || typeof l.y !== 'number') return false;
                                if (allTargets.some(t => t.list.id === l.id)) return false;
                                if (Math.abs(l.x - nx) >= 30 || Math.abs(l.y - ny) >= 30) return false;
                                const dNode = document.querySelector(`.kanban-list[data-id="${l.id}"]`);
                                if (l.isTempHiddenForPacking || (dNode && dNode.classList.contains('hidden-list'))) return false;
                                return true;
                            });
                            if (over) {
                                // Disable diagonal stair-stepping to strictly enforce auto-alignment
                                collision = false;
                            } else {
                                collision = false;
                            }
                        }
                        if (list.isManualLayout) return;
                        
                        if (list.x !== nx || list.y !== ny) {
                            list.x = nx;
                            list.y = ny;
                            layoutModified = true;
                            
                            // Synchronous DOM injection guarantees layout math doesn't trigger feedback loop re-renders
                            if (domNode) {
                                domNode.style.left = nx + 'px';
                                domNode.style.top = ny + 'px';
                            }
                        }
                    });
                });
            };
            
            if (allTargets.length > 0) {
                const trelloTargets = allTargets.filter(t => t.list.trackerType !== 'trelloSpeech' && t.list.trackerType !== 'trello3' && t.list.trackerType !== 'ads' && t.list.trackerType !== 'ads2');
                const speechTargets = allTargets.filter(t => t.list.trackerType === 'trelloSpeech');
                const trello3Targets = allTargets.filter(t => t.list.trackerType === 'trello3');
                const adsTargets = allTargets.filter(t => t.list.trackerType === 'ads' || t.list.trackerType === 'ads2');

                if (trelloTargets.length > 0) packTargets(trelloTargets);
                if (speechTargets.length > 0) packTargets(speechTargets);
                if (trello3Targets.length > 0) packTargets(trello3Targets);
                if (adsTargets.length > 0) packTargets(adsTargets);
            }
        });
    }
    return layoutModified;
};

if (syncInterval) clearInterval(syncInterval);
syncInterval = setInterval(syncTrello, 10000); // 10s intervals
setTimeout(syncTrello, 500);

let syncPipedriveInterval = null;
let cachedPipedriveStages = {};
let lastPipedriveStagesFetch = {};
let pipedriveRateLimitUntil = 0;

async function syncPipedrive() {
    if (document.hidden) return;
    const isHoveringCard = !!document.querySelector('.card:hover, .trello-task-card:hover, .kanban-card:hover');
    if (isGlobalDragging || isHoveringCard) return;
    if (!pipedriveDomain || !pipedriveToken) return;
    if (Date.now() < pipedriveRateLimitUntil) {
        return;
    }
    const curBoard = boards.find(b => b.id === activeBoardId);
    if (!curBoard) return;
    
    const mappedLists = curBoard.lists.filter(l => l.pipedriveStageId);
    if (mappedLists.length === 0) return;
    
    const mappedStageIds = mappedLists.map(l => String(l.pipedriveStageId));
    const uniquePipelineIds = new Set();
    
    mappedLists.forEach(l => {
        const pId = l.pipedrivePipelineId || curBoard.pipedrivePipelineId;
        if (pId && String(pId) !== "null" && String(pId) !== "undefined") {
            uniquePipelineIds.add(String(pId));
        }
    });
    
    if (uniquePipelineIds.size === 0) return;
    
    try {
        const promises = [];
        const stagePromises = [];
        const pipelineStagesToFetch = [];
        
        Array.from(uniquePipelineIds).forEach(pipelineId => {
            promises.push(fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/deals?pipeline_id=${pipelineId}&status=open&limit=500&api_token=${pipedriveToken}`));
            
            const now = Date.now();
            if (!cachedPipedriveStages[pipelineId] || (now - (lastPipedriveStagesFetch[pipelineId] || 0)) > 3600000) {
                pipelineStagesToFetch.push(pipelineId);
                stagePromises.push(fetch(`https://${pipedriveDomain}.pipedrive.com/api/v1/stages?pipeline_id=${pipelineId}&api_token=${pipedriveToken}`));
            }
        });
        
        const responses = await Promise.all([...promises, ...stagePromises]);
        let hitRateLimit = false;
        
        for (const res of responses) {
            if (res.status === 429) {
                hitRateLimit = true;
            } else if (!res.ok) {
                return; // Ignore failures and skip sync loop
            }
        }
        
        if (hitRateLimit) {
            pipedriveRateLimitUntil = Date.now() + 5 * 60 * 1000;
            showToast("Pipedrive API limit reached. Pausing sync for 5 minutes.");
            return;
        }
        
        const dealResponses = responses.slice(0, promises.length);
        const stageResponses = responses.slice(promises.length);
        
        const dealPayloads = await Promise.all(dealResponses.map(res => res.json()));
        const stagePayloads = await Promise.all(stageResponses.map(res => res.json()));
        
        let allPipedriveDealsMap = new Map();
        let allPipedriveStages = [];
        
        for (let i = 0; i < dealPayloads.length; i++) {
            const arr = dealPayloads[i].data || [];
            arr.forEach(d => allPipedriveDealsMap.set(d.id, d));
        }
        let allPipedriveDeals = Array.from(allPipedriveDealsMap.values());
        
        stagePayloads.forEach((payload, index) => {
            const pid = pipelineStagesToFetch[index];
            cachedPipedriveStages[pid] = payload.data || [];
            lastPipedriveStagesFetch[pid] = Date.now();
        });
        
        Array.from(uniquePipelineIds).forEach(pipelineId => {
            if (cachedPipedriveStages[pipelineId]) {
                allPipedriveStages = allPipedriveStages.concat(cachedPipedriveStages[pipelineId]);
            }
        });
        
        if (!curBoard.telemetry) curBoard.telemetry = {};
        let needsRender = false;
        
        const localOrderingMap = {};
        const adsMetricsMemory = {};
        const pinnedMemory = {};
        
        const oldStateStr = JSON.stringify(curBoard.lists.map(l => l.cards.filter(c => c.isPipedrive)));
        
        curBoard.lists.forEach(l => {
            if (l.pipedriveStageId) {
                localOrderingMap[String(l.pipedriveStageId)] = l.cards.filter(c => c.isPipedrive).map(c => String(c.id));
                const pStage = allPipedriveStages.find(ps => String(ps.id) === String(l.pipedriveStageId));
                if (pStage && l.title !== pStage.name) {
                    l.title = pStage.name;
                    needsRender = true;
                }
            }
            l.cards.forEach(c => {
                 if (c.adsMetrics && c.isPipedrive) {
                     adsMetricsMemory[c.id] = c.adsMetrics;
                 }
                 if (c.isPinned && c.isPipedrive) {
                     pinnedMemory[c.id] = c.isPinned;
                 }
            });
            l.cards = l.cards.filter(c => !c.isPipedrive);
        });
        
        allPipedriveDeals.forEach(pDeal => {
            const pStageIdStr = String(pDeal.stage_id);
            if (!mappedStageIds.includes(pStageIdStr)) return;
            
            const pdVirtualId = "pd_" + pDeal.id; // Prefix to avoid numeric tracking issues!
            
            let record = curBoard.telemetry[pdVirtualId];
            if (!record) {
                record = { 
                    listId: pStageIdStr, 
                    startTime: Date.now(),
                    history: []
                };
                curBoard.telemetry[pdVirtualId] = record;
                needsRender = true;
            } else if (String(record.listId) !== pStageIdStr) {
                if (!record.history) record.history = [];
                const elapsedMs = Date.now() - record.startTime;
                
                const oldList = curBoard.lists.find(l => String(l.pipedriveStageId) === String(record.listId));
                const oldListName = oldList ? oldList.title : "Unknown Stage";
                
                record.history.push({
                    listId: record.listId,
                    listName: oldListName,
                    startTime: record.startTime,
                    endTime: Date.now(),
                    durationMs: elapsedMs
                });
                
                record.listId = pStageIdStr;
                record.startTime = Date.now();
                needsRender = true;
            }
            
            const targetLists = curBoard.lists.filter(l => String(l.pipedriveStageId) === pStageIdStr);
            targetLists.forEach(targetList => {
                targetList.cards.push({
                    id: pdVirtualId,
                    title: pDeal.title,
                    isPipedrive: true,
                    pipedriveData: pDeal,
                    startTime: record.startTime,
                    adsMetrics: adsMetricsMemory[pdVirtualId],
                    isPinned: pinnedMemory[pdVirtualId],
                    color: record.color || null
                });
            });
        });
        
        curBoard.lists.forEach(l => {
            if (l.pipedriveStageId) {
                const stageIdStr = String(l.pipedriveStageId);
                const customOrder = localOrderingMap[stageIdStr];
                
                if (customOrder && customOrder.length > 0) {
                    l.cards.sort((a, b) => {
                        if (!a.isPipedrive && !b.isPipedrive) return 0;
                        if (!a.isPipedrive) return -1;
                        if (!b.isPipedrive) return 1;
                        
                        let indexA = customOrder.indexOf(String(a.id));
                        let indexB = customOrder.indexOf(String(b.id));
                        
                        if (indexA === -1) indexA = 999999;
                        if (indexB === -1) indexB = 999999;
                        
                        return indexA - indexB;
                    });
                }
            }
        });
        
        const newStateStr = JSON.stringify(curBoard.lists.map(l => l.cards.filter(c => c.isPipedrive)));
        if (oldStateStr !== newStateStr) {
            needsRender = true;
        }
        
        
        if (needsRender) {
            const currentlyDraggingOrHovering = isGlobalDragging || !!document.querySelector('.card:hover, .trello-task-card:hover, .kanban-card:hover');
            if (currentlyDraggingOrHovering) return;
            
            saveState();
            render();
        }
    } catch (e) {
        console.warn("Pipedrive Sync iteration failed", e);
    }
}

let isAppVisible = true;
let currentTrelloSyncInterval = 5000; // 5 seconds for Trello
let currentPipedriveSyncInterval = 60000; // 60 seconds for Pipedrive to respect 30k daily token limit

function restartSyncTimers() {
    if (syncInterval) clearInterval(syncInterval);
    if (syncPipedriveInterval) clearInterval(syncPipedriveInterval);
    
    syncInterval = setInterval(syncTrello, currentTrelloSyncInterval);
    syncPipedriveInterval = setInterval(syncPipedrive, currentPipedriveSyncInterval);
}

if(document) document.addEventListener("visibilitychange", () => {
    isAppVisible = document.visibilityState === "visible";
    currentTrelloSyncInterval = isAppVisible ? 5000 : 30000; // 5s visible, 30s background
    currentPipedriveSyncInterval = isAppVisible ? 60000 : 180000; // 60s visible, 3m background
    restartSyncTimers();
});

// Initial boot
setTimeout(syncTrello, 500);
setTimeout(syncPipedrive, 800);
restartSyncTimers();

function formatTrelloTime(startTime, hideMinutes = false, hideHours = false) {
    if (!startTime) return hideMinutes ? (hideHours ? '0d' : '0h') : '0m';
    const diffMs = Math.max(0, Date.now() - parseInt(startTime));
    const totalSecs = Math.floor(diffMs / 1000);
    const mins = Math.floor(totalSecs / 60);
    const hours = Math.floor(mins / 60);
    const days = Math.floor(hours / 24);
    
    let text = '';
    
    if (days >= 365) {
        const y = Math.floor(days / 365);
        const remDaysAfterY = days % 365;
        const mo = Math.floor(remDaysAfterY / 30);
        const d = remDaysAfterY % 30;
        
        text += `${y}y `;
        if (mo > 0) text += `${mo}m `;
        if (d > 0) text += `${d}d`;
    } else if (days >= 30) {
        const mo = Math.floor(days / 30);
        const d = days % 30;
        
        text += `${mo}m `;
        if (d > 0) text += `${d}d`;
    } else {
        if (hideMinutes) {
            if (days > 0) text += `${days}d `;
            if (!hideHours) text += `${hours % 24}h`;
            if (days === 0 && (hours === 0 || hideHours)) text = hideHours ? '< 1d' : '< 1h';
        } else {
            if (days > 0) text += `${days}d `;
            if (!hideHours && (hours > 0 || days > 0)) text += `${hours % 24}h `;
            text += `${mins % 60}m`;
            if (days === 0 && hours === 0 && mins === 0) text = '0m';
        }
    }
    
    return text.trim();
}

setInterval(() => {
    if (isGlobalDragging || document.hidden) return;
    document.querySelectorAll('.trello-clock, .trello-age-clock').forEach(clock => {
        const hideMins = clock.classList.contains('trello-age-clock');
        const hideHours = clock.classList.contains('hide-hours');
        const text = formatTrelloTime(clock.dataset.startTime, hideMins, hideHours);
        const span = clock.querySelector('.clock-text');
        if (span && span.textContent !== text) span.textContent = text;
    });
}, 1000);

// Initial state load
render();
setInterval(() => { 
    if (document.hidden) return;
    const isHoveringCard = !!document.querySelector('.card:hover, .trello-task-card:hover, .kanban-card:hover');
    if (!isGlobalDragging && !isHoveringCard) render(); 
}, 60000);

document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
        // No full render here: it rebuilt the whole board on every return and made it flash.
        // The syncs below (and the Firebase listener) re-render only when the data really changed.
        if (typeof syncTrello === 'function') syncTrello();
        if (typeof syncPipedrive === 'function') syncPipedrive();
    }
});

window.openAddClientModal = function() {
    const smCount = boards.filter(b => b.type === 'social_scheduler').length;
    document.getElementById('newBoardTitle').value = 'Client ' + (smCount + 1);
    pendingNewBoardType = 'social_scheduler';
    document.querySelector('#addBoardModal h3').textContent = 'إضافة عميل جديد';
    document.getElementById('addBoardModal').classList.add('active');
    setTimeout(() => document.getElementById('newBoardTitle').focus(), 50);
};

window.reindexMediaBadges = function() {
    const gallery = document.getElementById('smMediaGallery');
    if (!gallery) return;
    const badges = gallery.querySelectorAll('.sm-gallery-badge');
    badges.forEach((badge, index) => {
        badge.textContent = index + 1;
    });
};

window.removeMediaItem = function(elem) {
    if (elem) {
        window.showConfirmModal(() => {
            const wrap = elem.closest('.frame-io-media') || (elem.closest('#smMediaGallery') ? elem.closest('#smMediaGallery > div') : null);
            const targetToRemove = wrap || elem.parentElement;
            if (targetToRemove) targetToRemove.remove();
            
            const gallery = document.getElementById('smMediaGallery');
            if (gallery && gallery.children.length === 0) {
                document.getElementById('smMediaPreviewContainer').style.display = 'none';
            } else {
                window.reindexMediaBadges();
            }

            // Immediately save the changes so reopening the modal doesn't bring the deleted media back
            if (typeof window.saveSocialDraft === 'function' && window.currentEditingSocialPostId) {
                window.saveSocialDraft(true);
            }
        });
    }
};

window.showConfirmModal = function(callback, titleText, descText) {
    const modal = document.getElementById('globalConfirmModal');
    if (!modal) {
        if(callback) callback();
        return;
    }
    
    const titleEl = modal.querySelector('h3');
    const descEl = modal.querySelector('p');
    
    if (titleEl && descEl) {
        if (!titleEl.hasAttribute('data-orig')) titleEl.setAttribute('data-orig', titleEl.innerText);
        if (!descEl.hasAttribute('data-orig')) descEl.setAttribute('data-orig', descEl.innerText);
        
        titleEl.innerText = titleText || titleEl.getAttribute('data-orig');
        descEl.innerText = descText || descEl.getAttribute('data-orig');
    }
    
    const btnYes = document.getElementById('globalConfirmYesBtn');
    const btnCancel = document.getElementById('globalConfirmCancelBtn');
    
    // Clear old listeners by cloning
    const newBtnYes = btnYes.cloneNode(true);
    const newBtnCancel = btnCancel.cloneNode(true);
    btnYes.parentNode.replaceChild(newBtnYes, btnYes);
    btnCancel.parentNode.replaceChild(newBtnCancel, btnCancel);
    
    modal.classList.add('active');
    
    if(newBtnYes) newBtnYes.onclick = function() {
        modal.classList.remove('active');
        if(callback) callback();
    };
    
    if(newBtnCancel) newBtnCancel.onclick = function() {
        modal.classList.remove('active');
    };
};

window.showAdsCardOptions = function(card, activeBoard, onUpdate) {
    const hasIssue = activeBoard.adCardIssues && activeBoard.adCardIssues[card.id];
    const isWhatsappActive = activeBoard.adCardWhatsapp && activeBoard.adCardWhatsapp[card.id];
    const hasTax = activeBoard.adCardTax && activeBoard.adCardTax[card.id];
    const needsLaunch = activeBoard.adCardLaunch && activeBoard.adCardLaunch[card.id];
    const needsInquiry = activeBoard.adCardInquire && activeBoard.adCardInquire[card.id];

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay active';
    overlay.style.zIndex = '9999';
    overlay.style.alignItems = 'center';

    const content = document.createElement('div');
    content.className = 'modal-content';
    content.style.maxWidth = '350px';
    content.style.textAlign = 'center';
    content.style.borderRadius = '16px';
    content.style.padding = '32px 24px';

    const titleEl = document.createElement('h3');
    titleEl.innerText = "خيارات الإجراءات";
    titleEl.style.margin = "0 0 24px";
    titleEl.style.fontSize = "18px";
    titleEl.style.color = "#1e293b";
    titleEl.style.fontWeight = "700";
    titleEl.style.fontFamily = "inherit";
    content.appendChild(titleEl);

    const subContainer = document.createElement('div');
    subContainer.style.background = '#f8fafc';
    subContainer.style.border = '1px solid #e2e8f0';
    subContainer.style.borderRadius = '8px';
    subContainer.style.padding = '12px';
    subContainer.style.marginBottom = '24px';
    subContainer.style.textAlign = 'right';

    const subLabel = document.createElement('label');
    subLabel.innerText = 'تاريخ بداية الاشتراك (30 يوم):';
    subLabel.style.display = 'block';
    subLabel.style.fontSize = '13px';
    subLabel.style.fontWeight = '600';
    subLabel.style.color = '#475569';
    subLabel.style.marginBottom = '8px';

    const subInput = document.createElement('input');
    subInput.type = 'date';
    subInput.style.width = '100%';
    subInput.style.padding = '8px';
    subInput.style.borderRadius = '6px';
    subInput.style.border = '1px solid #cbd5e1';
    subInput.style.fontFamily = 'inherit';
    subInput.style.boxSizing = 'border-box';
    
    if (activeBoard.adCardSubscription && activeBoard.adCardSubscription[card.id]) {
        subInput.value = activeBoard.adCardSubscription[card.id];
    }

    subInput.onchange = (e) => {
        if (!activeBoard.adCardSubscription) activeBoard.adCardSubscription = {};
        if (e.target.value) {
            activeBoard.adCardSubscription[card.id] = e.target.value;
        } else {
            delete activeBoard.adCardSubscription[card.id];
        }
        saveState();
        render(); // Reflect changes immediately in background
    };

    subContainer.appendChild(subLabel);
    subContainer.appendChild(subInput);
    content.appendChild(subContainer);

    const btnIssue = document.createElement('button');
    btnIssue.style.width = '100%';
    btnIssue.style.padding = '12px';
    btnIssue.style.borderRadius = '8px';
    btnIssue.style.border = hasIssue ? '1px solid #ef4444' : '1px solid #cbd5e1';
    btnIssue.style.background = hasIssue ? '#fee2e2' : 'white';
    btnIssue.style.color = hasIssue ? '#ef4444' : '#475569';
    btnIssue.style.fontWeight = '600';
    btnIssue.style.fontFamily = "inherit";
    btnIssue.style.cursor = 'pointer';
    btnIssue.style.display = 'flex';
    btnIssue.style.alignItems = 'center';
    btnIssue.style.justifyContent = 'center';
    btnIssue.style.gap = '8px';
    btnIssue.style.marginBottom = '12px';
    btnIssue.style.transition = 'all 0.2s';
    btnIssue.onmouseover = () => btnIssue.style.background = hasIssue ? '#f87171' : '#f8fafc';
    btnIssue.onmouseout = () => btnIssue.style.background = hasIssue ? '#fee2e2' : 'white';
    
    const ccIcon = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="1" y="4" width="22" height="16" rx="2" ry="2"></rect><line x1="1" y1="10" x2="23" y2="10"></line></svg>`;
    btnIssue.innerHTML = `${ccIcon} ${hasIssue ? 'إزالة مشكلة البطاقة' : 'مشكلة في البطاقة'}`;

    btnIssue.onclick = () => {
        if (!activeBoard.adCardIssues) activeBoard.adCardIssues = {};
        if (hasIssue) delete activeBoard.adCardIssues[card.id];
        else activeBoard.adCardIssues[card.id] = true;
        document.body.removeChild(overlay);
        if (onUpdate) onUpdate();
    };

    const btnWhatsapp = document.createElement('button');
    btnWhatsapp.style.width = '100%';
    btnWhatsapp.style.padding = '12px';
    btnWhatsapp.style.borderRadius = '8px';
    btnWhatsapp.style.border = isWhatsappActive ? '1px solid #22c55e' : '1px solid #cbd5e1';
    btnWhatsapp.style.background = isWhatsappActive ? '#dcfce7' : 'white';
    btnWhatsapp.style.color = isWhatsappActive ? '#16a34a' : '#475569';
    btnWhatsapp.style.fontWeight = '600';
    btnWhatsapp.style.fontFamily = "inherit";
    btnWhatsapp.style.cursor = 'pointer';
    btnWhatsapp.style.display = 'flex';
    btnWhatsapp.style.alignItems = 'center';
    btnWhatsapp.style.justifyContent = 'center';
    btnWhatsapp.style.gap = '8px';
    btnWhatsapp.style.marginBottom = '12px';
    btnWhatsapp.style.transition = 'all 0.2s';
    btnWhatsapp.onmouseover = () => btnWhatsapp.style.background = isWhatsappActive ? '#86efac' : '#f8fafc';
    btnWhatsapp.onmouseout = () => btnWhatsapp.style.background = isWhatsappActive ? '#dcfce7' : 'white';

    const waIcon = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path></svg>`;
    btnWhatsapp.innerHTML = `${waIcon} ${isWhatsappActive ? 'إلغاء أتمتة الواتساب' : 'تفعيل أتمتة الواتساب'}`;

    btnWhatsapp.onclick = () => {
        if (!activeBoard.adCardWhatsapp) activeBoard.adCardWhatsapp = {};
        if (isWhatsappActive) delete activeBoard.adCardWhatsapp[card.id];
        else activeBoard.adCardWhatsapp[card.id] = true;
        document.body.removeChild(overlay);
        if (onUpdate) onUpdate();
    };

    const btnTax = document.createElement('button');
    btnTax.style.width = '100%';
    btnTax.style.padding = '12px';
    btnTax.style.borderRadius = '8px';
    btnTax.style.border = hasTax ? '1px solid #ef4444' : '1px solid #cbd5e1';
    btnTax.style.background = hasTax ? '#fee2e2' : 'white';
    btnTax.style.color = hasTax ? '#b91c1c' : '#475569';
    btnTax.style.fontWeight = '600';
    btnTax.style.fontFamily = "inherit";
    btnTax.style.cursor = 'pointer';
    btnTax.style.display = 'flex';
    btnTax.style.alignItems = 'center';
    btnTax.style.justifyContent = 'center';
    btnTax.style.gap = '8px';
    btnTax.style.marginBottom = '12px';
    btnTax.style.transition = 'all 0.2s';
    btnTax.onmouseover = () => btnTax.style.background = hasTax ? '#fca5a5' : '#f8fafc';
    btnTax.onmouseout = () => btnTax.style.background = hasTax ? '#fee2e2' : 'white';

    const taxIconHtml = `<svg width="20" height="20" viewBox="0 0 24 24"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" fill="${hasTax ? '#ef4444' : 'none'}" stroke="${hasTax ? '#991b1b' : 'currentColor'}" stroke-width="2" stroke-linejoin="round"/><line x1="12" y1="9" x2="12" y2="14" stroke="${hasTax ? '#ffffff' : 'currentColor'}" stroke-width="3" stroke-linecap="round"/><circle cx="12" cy="17.5" r="1.5" fill="${hasTax ? '#ffffff' : 'currentColor'}"/></svg>`;
    btnTax.innerHTML = `${taxIconHtml} ${hasTax ? 'إزالة الضريبة' : 'إضافة ضريبة'}`;

    btnTax.onclick = () => {
        if (!activeBoard.adCardTax) activeBoard.adCardTax = {};
        if (hasTax) delete activeBoard.adCardTax[card.id];
        else activeBoard.adCardTax[card.id] = true;
        document.body.removeChild(overlay);
        if (onUpdate) onUpdate();
    };

    const btnLaunch = document.createElement('button');
    btnLaunch.style.width = '100%';
    btnLaunch.style.padding = '12px';
    btnLaunch.style.borderRadius = '8px';
    btnLaunch.style.border = needsLaunch ? '1px solid #3b82f6' : '1px solid #cbd5e1';
    btnLaunch.style.background = needsLaunch ? '#dbeafe' : 'white';
    btnLaunch.style.color = needsLaunch ? '#2563eb' : '#475569';
    btnLaunch.style.fontWeight = '600';
    btnLaunch.style.fontFamily = "inherit";
    btnLaunch.style.cursor = 'pointer';
    btnLaunch.style.display = 'flex';
    btnLaunch.style.alignItems = 'center';
    btnLaunch.style.justifyContent = 'center';
    btnLaunch.style.gap = '8px';
    btnLaunch.style.marginBottom = '12px';
    btnLaunch.style.transition = 'all 0.2s';
    btnLaunch.onmouseover = () => btnLaunch.style.background = needsLaunch ? '#bfdbfe' : '#f8fafc';
    btnLaunch.onmouseout = () => btnLaunch.style.background = needsLaunch ? '#dbeafe' : 'white';

    const launchIconHtml = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 11 18-5v12L3 14v-3z"></path><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"></path></svg>`;
    btnLaunch.innerHTML = `${launchIconHtml} ${needsLaunch ? 'إلغاء إطلاق الإعلان' : 'تفعيل إطلاق الإعلان'}`;

    btnLaunch.onclick = () => {
        if (!activeBoard.adCardLaunch) activeBoard.adCardLaunch = {};
        if (needsLaunch) delete activeBoard.adCardLaunch[card.id];
        else activeBoard.adCardLaunch[card.id] = true;
        document.body.removeChild(overlay);
        if (onUpdate) onUpdate();
    };

    const btnInquire = document.createElement('button');
    btnInquire.style.width = '100%';
    btnInquire.style.padding = '12px';
    btnInquire.style.borderRadius = '8px';
    btnInquire.style.border = needsInquiry ? '1px solid #a855f7' : '1px solid #cbd5e1';
    btnInquire.style.background = needsInquiry ? '#f3e8ff' : 'white';
    btnInquire.style.color = needsInquiry ? '#7e22ce' : '#475569';
    btnInquire.style.fontWeight = '600';
    btnInquire.style.fontFamily = "inherit";
    btnInquire.style.cursor = 'pointer';
    btnInquire.style.display = 'flex';
    btnInquire.style.alignItems = 'center';
    btnInquire.style.justifyContent = 'center';
    btnInquire.style.gap = '8px';
    btnInquire.style.marginBottom = '24px';
    btnInquire.style.transition = 'all 0.2s';
    btnInquire.onmouseover = () => btnInquire.style.background = needsInquiry ? '#e9d5ff' : '#f8fafc';
    btnInquire.onmouseout = () => btnInquire.style.background = needsInquiry ? '#f3e8ff' : 'white';

    const inquireIconHtml = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`;
    btnInquire.innerHTML = `${inquireIconHtml} ${needsInquiry ? 'إلغاء الاستفسار عن الأداء' : 'استفسار عن الأداء'}`;

    btnInquire.onclick = () => {
        if (!activeBoard.adCardInquire) activeBoard.adCardInquire = {};
        if (needsInquiry) delete activeBoard.adCardInquire[card.id];
        else activeBoard.adCardInquire[card.id] = true;
        document.body.removeChild(overlay);
        if (onUpdate) onUpdate();
    };

    const btnCancel = document.createElement('button');
    btnCancel.innerText = 'إلغاء';
    btnCancel.style.width = '100%';
    btnCancel.style.padding = '10px';
    btnCancel.style.borderRadius = '8px';
    btnCancel.style.border = 'none';
    btnCancel.style.background = '#f1f5f9';
    btnCancel.style.color = '#64748b';
    btnCancel.style.fontWeight = '600';
    btnCancel.style.fontFamily = "inherit";
    btnCancel.style.cursor = 'pointer';
    btnCancel.onclick = () => document.body.removeChild(overlay);

    content.appendChild(btnIssue);
    content.appendChild(btnWhatsapp);
    content.appendChild(btnTax);
    content.appendChild(btnLaunch);
    content.appendChild(btnInquire);
    content.appendChild(btnCancel);

    overlay.onclick = (e) => {
        if (e.target === overlay) document.body.removeChild(overlay);
    };

    overlay.appendChild(content);
    document.body.appendChild(overlay);
};

window.handleMediaUpload = function(input) {
    if (input.files && input.files.length > 0) {
        const previewContainer = document.getElementById('smMediaPreviewContainer');
        const gallery = document.getElementById('smMediaGallery');
        
        previewContainer.style.display = 'block';
        
        Array.from(input.files).forEach((file) => {
            const fileUrl = URL.createObjectURL(file);
            const wrap = document.createElement('div');
            wrap.style.cssText = 'position: relative; width: 100%; max-width: 160px; border-radius: 8px; overflow: hidden; border: 1px solid #edf2f7; background: #fff; display: flex; flex-direction: column; flex-shrink: 0; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);';
            
            const delBtn = `<button style="position: absolute; top: 6px; right: 6px; z-index: 10; background: rgba(255,255,255,0.95); color: #e53e3e; border-radius: 50%; width: 22px; height: 22px; border: none; font-size: 14px; font-weight: bold; display: flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; line-height: 1; box-shadow: 0 1px 3px rgba(0,0,0,0.2);" onclick="event.stopPropagation(); window.removeMediaItem(this)">×</button>`;
            const badge = `<div class="sm-gallery-badge" style="position: absolute; top: 6px; left: 6px; z-index: 10; background: #f97316; color: white; border-radius: 50%; width: 22px; height: 22px; font-size: 11px; font-weight: bold; display: flex; align-items: center; justify-content: center; box-shadow: 0 1px 3px rgba(0,0,0,0.2);"></div>`;
            const sizeMB = (file.size / (1024 * 1024)).toFixed(2);
            const sizeBadge = `<div style="position: absolute; bottom: 8px; left: 50%; transform: translateX(-50%); z-index: 10; background: rgba(0,0,0,0.65); color: white; border-radius: 4px; padding: 3px 6px; font-size: 10px; font-weight: 500; white-space: nowrap;">MB ${sizeMB}</div>`;
            
            const isVideo = file.type.startsWith('video/');
            const mediaTypeLabel = isVideo ? 'فيديو' : 'صورة';
            const mediaElem = isVideo 
                ? `<video class="sm-gallery-vid" src="${fileUrl}" style="width: 100%; height: 100%; object-fit: cover; position: absolute; top:0; left:0; z-index: 1;" muted></video>`
                : `<img class="sm-gallery-img" src="${fileUrl}" style="width: 100%; height: 100%; object-fit: cover; position: absolute; top:0; left:0; z-index: 1;">`;
            const clickHandler = isVideo ? `window.viewMediaFull('${fileUrl}', 'video')` : `window.viewMediaFull('${fileUrl}', 'image')`;
            
            wrap.innerHTML = `
                <div style="width: 100%; aspect-ratio: 9/16; background: #1e293b; position: relative; overflow: hidden; cursor:pointer;" onclick="${clickHandler}">
                    ${mediaElem}
                    ${delBtn}
                    ${badge}
                    ${sizeBadge}
                </div>
                <div style="padding: 10px; background: #ffffff; display: flex; justify-content: center; border-top: 1px solid #edf2f7;">
                    <button onclick="${clickHandler}" style="width: 100%; background: #3b82f6; color: white; border: none; border-radius: 6px; padding: 8px 0; font-size: 12px; font-weight: 600; cursor: pointer; transition: background 0.2s;">
                        عرض ال${mediaTypeLabel}
                    </button>
                </div>
            `;
            gallery.appendChild(wrap);
        });
        
        window.reindexMediaBadges();
        
        // Reset file input so picking the identical file again still triggers change event
        input.value = '';
    }
};

window.clearMediaUpload = function(event) {
    if (event) event.stopPropagation();
    const input = document.getElementById('smMediaInput');
    if (input) input.value = '';
    
    const previewContainer = document.getElementById('smMediaPreviewContainer');
    if (previewContainer) previewContainer.style.display = 'none';
    const uploadPrompt = document.getElementById('smUploadPrompt');
    if (uploadPrompt) uploadPrompt.style.display = 'flex';
    
    const gallery = document.getElementById('smMediaGallery');
    if (gallery) {
        // Pause all videos before clearing to kill audio
        const vids = gallery.querySelectorAll('video');
        vids.forEach(v => { v.pause(); v.src = ''; });
        gallery.innerHTML = '';
    }
};

// Intelligently compresses media into a tiny base64 thumbnail to save localStorage space!
window.saveSocialDraft = async function(isAutoSave = false) {
    try {
        const activeBoard = boards.find(b => b.id === activeBoardId);
        
        if (!activeBoard || activeBoard.type !== 'social_scheduler') {
            if (!isAutoSave) console.error('No active board or wrong type', activeBoard);
            return;
        }
        
        const textArea = document.querySelector('.sm-textarea');
        const textContent = textArea ? textArea.value.trim() : '';
        const input = document.getElementById('smMediaInput');
        
        let mediaItems = [];
        
        // Safety check - we extract a thumbnail immediately so it doesn't break localStorage limits
        const gallery = document.getElementById('smMediaGallery');
        const hasInputFiles = input && input.files && input.files.length > 0;
        const nodes = gallery ? gallery.querySelectorAll('.sm-gallery-img, .sm-gallery-vid') : [];
        const frameIoNodes = gallery ? gallery.querySelectorAll('.frame-io-media') : [];
        
        if (hasInputFiles || nodes.length > 0 || frameIoNodes.length > 0) {
            if (gallery) {
                if (nodes.length > 0) {
                    const MAX_THUMB_SIZE = 1200;
                    const canvas = document.createElement('canvas');
                    const ctx = canvas.getContext('2d');
                    
                    for (let i = 0; i < nodes.length; i++) {
                        const node = nodes[i];
                        const isVid = node.classList.contains('sm-gallery-vid');
                        let compressedDataUrl = null;
                        
                        try {
                            if (!isVid && node.src && node.src !== window.location.href) {
                                if (!node.complete) {
                                    await new Promise(res => { node.onload = res; node.onerror = res; });
                                }
                                if (node.naturalWidth > 0) {
                                    const scale = Math.min(MAX_THUMB_SIZE / node.naturalWidth, MAX_THUMB_SIZE / node.naturalHeight, 1);
                                    canvas.width = node.naturalWidth * scale;
                                    canvas.height = node.naturalHeight * scale;
                                    ctx.drawImage(node, 0, 0, canvas.width, canvas.height);
                                    compressedDataUrl = canvas.toDataURL('image/jpeg', 0.8);
                                }
                            } else if (isVid && node.src && node.src !== window.location.href) {
                                if (node.readyState >= 2 && node.videoWidth > 0) {
                                    const scale = Math.min(MAX_THUMB_SIZE / node.videoWidth, MAX_THUMB_SIZE / node.videoHeight, 1);
                                    canvas.width = node.videoWidth * scale;
                                    canvas.height = node.videoHeight * scale;
                                    ctx.drawImage(node, 0, 0, canvas.width, canvas.height);
                                    compressedDataUrl = canvas.toDataURL('image/jpeg', 0.8);
                                }
                            }
                        } catch (err) {
                            console.error('Failed to compress thumbnail index ' + i, err);
                        }
                        
                        if (compressedDataUrl) {
                            mediaItems.push({ type: isVid ? 'video' : 'image', dataUrl: compressedDataUrl });
                        }
                    }
                }
                
                if (frameIoNodes.length > 0) {
                    for (let i = 0; i < frameIoNodes.length; i++) {
                        const urlAttr = frameIoNodes[i].getAttribute('data-url');
                        const urlThumb = frameIoNodes[i].getAttribute('data-thumbnail');
                        const mediaType = frameIoNodes[i].getAttribute('data-media-type');
                        const duration = frameIoNodes[i].getAttribute('data-duration');
                        if (urlAttr) {
                            mediaItems.push({ 
                                type: 'frame-io', 
                                url: urlAttr,
                                thumbnail: urlThumb || null,
                                mediaType: mediaType || null,
                                duration: duration || null
                            });
                        }
                    }
                }
            }
        }
        
        if (!textContent && mediaItems.length === 0) {
            if (!isAutoSave) {
                alert('يرجى إضافة نص أو وسائط');
                return;
            } else {
                // If the post is auto-saving but has become completely empty, we brutally delete it
                if (window.currentEditingSocialPostId) {
                    const idx = activeBoard.cards.findIndex(c => c.id === window.currentEditingSocialPostId);
                    if (idx > -1) {
                        activeBoard.cards.splice(idx, 1);
                        saveState();
                        render();
                        
                        const listEl = document.getElementById('smModalPostsList');
                        if (listEl) {
                            const activeSidebarItem = listEl.querySelector(`div[data-id="${window.currentEditingSocialPostId}"]`);
                            if (activeSidebarItem) activeSidebarItem.remove();
                        }
                        
                        // Since it's totally empty and deleted, clear the current editing id
                        // so any further typing spawns a fresh new post
                        window.currentEditingSocialPostId = null;
                        
                        // highlight the "+ new post" area intuitively
                        setTimeout(() => window.openCreatePostModal(null), 50);
                    }
                }
                return;
            }
        }
        
        const opts = window.activeSocialDateOptions || { year: new Date().getFullYear(), month: new Date().getMonth(), date: new Date().getDate() };
        const dateStr = `${opts.year}-${opts.month}-${opts.date}`;
        let status = 'مسودة';
        
        const statusBtn = document.querySelector('.sm-toggle-btn.active');
        if (statusBtn) status = statusBtn.textContent.trim();
        
        const newDraft = {
            id: window.currentEditingSocialPostId || ('post-' + Date.now()),
            title: textContent.substring(0, 50) + (textContent.length > 50 ? '...' : ''),
            fullText: textContent,
            dateStr: dateStr,
            status: status,
            mediaItems: mediaItems.length > 0 ? mediaItems : null
        };
        
        activeBoard.cards = activeBoard.cards || [];
        
        if (window.currentEditingSocialPostId) {
            const idx = activeBoard.cards.findIndex(c => c.id === window.currentEditingSocialPostId);
            if (idx > -1) {
                activeBoard.cards[idx] = newDraft;
            } else {
                activeBoard.cards.push(newDraft);
            }
        } else {
            activeBoard.cards.push(newDraft);
        }
        
        saveState();
        
        if (!isAutoSave) {
            // Close modal and reset fields
            const modal = document.getElementById('createPostModal');
            if (modal) modal.classList.remove('active');
            if (textArea) textArea.value = '';
            if (window.clearMediaUpload) window.clearMediaUpload();
        }
        
        render();
        if (typeof showToast === 'function' && !isAutoSave) showToast('تم الحفظ بنجاح');
        
        if (isAutoSave) {
            const listEl = document.getElementById('smModalPostsList');
            if (listEl) {
                const activeSidebarItem = listEl.querySelector(`div[data-id="${newDraft.id}"]`);
                if (activeSidebarItem && activeSidebarItem.children.length >= 3) {
                    let mediaThumbHtml = `<div style="font-size:12px; margin-left:6px; flex-shrink:0;">📝</div>`;
                    if (newDraft.mediaItems && newDraft.mediaItems.length > 0) {
                        const m = newDraft.mediaItems[0];
                        if (m.dataUrl && (!m.type || m.type === 'image')) {
                            mediaThumbHtml = `<img src="${m.dataUrl}" style="width:24px; height:24px; border-radius:4px; object-fit:cover; margin-left:6px; flex-shrink:0;">`;
                        } else if (m.thumbnail) {
                            mediaThumbHtml = `<img src="${m.thumbnail}" style="width:24px; height:24px; border-radius:4px; object-fit:cover; margin-left:6px; flex-shrink:0;">`;
                        } else if (m.type === 'frame-io' || m.type === 'video' || (m.dataUrl && m.dataUrl.startsWith('data:video/'))) {
                            mediaThumbHtml = `<div style="width:24px; height:24px; border-radius:4px; background:#1e293b; color:white; display:flex; align-items:center; justify-content:center; margin-left:6px; flex-shrink:0;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg></div>`;
                        }
                    }
                    activeSidebarItem.children[1].outerHTML = mediaThumbHtml;
                }
            }
        }
        
        // Auto select sidebar
        setTimeout(() => {
            const cells = document.querySelectorAll('.sm-cal-cell.selected');
            if (cells.length > 0) cells[0].click();
        }, 50);

    } catch (e) {
        console.error("Critical error in saveSocialDraft:", e);
        alert("حدث خطأ أثناء حفظ المنشور: " + e.message);
    }
};

window.viewMediaFull = function(src, type) {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed; top:0; left:0; width:100vw; height:100vh; background:rgba(0,0,0,0.9); z-index:999999; display:flex; align-items:center; justify-content:center; cursor:pointer; opacity:0; transition:opacity 0.2s;';
    
    let content = '';
    if (type === 'video') {
        content = `<video src="${src}" controls autoplay style="height:90vh; width:auto; max-width:90vw; border-radius:8px; box-shadow:0 20px 25px -5px rgba(0,0,0,0.5); cursor:default; object-fit:contain;" onclick="event.stopPropagation()"></video>`;
    } else {
        content = `<img src="${src}" style="height:90vh; width:auto; max-width:90vw; border-radius:8px; box-shadow:0 20px 25px -5px rgba(0,0,0,0.5); cursor:default; object-fit:contain;" onclick="event.stopPropagation()">`;
    }
    
    overlay.innerHTML = `
        <button style="position:absolute; top:20px; right:20px; background:rgba(255,255,255,0.1); border:none; color:white; width:40px; height:40px; border-radius:50%; font-size:24px; display:flex; align-items:center; justify-content:center; cursor:pointer; transition:background 0.2s;" onmouseover="this.style.background='rgba(255,255,255,0.2)'" onmouseout="this.style.background='rgba(255,255,255,0.1)'">×</button>
        ${content}
    `;
    
    document.body.appendChild(overlay);
    
    // trigger reflow for opacity transition
    void overlay.offsetWidth;
    overlay.style.opacity = '1';
    
    const closeOverlay = () => {
        overlay.style.opacity = '0';
        setTimeout(() => overlay.remove(), 200);
    };
    
    // allow clicking on backdrop or X to close
    if(overlay) overlay.onclick = closeOverlay;
    const closeBtn = overlay.querySelector('button');
    if (closeBtn) if(closeBtn) closeBtn.onclick = closeOverlay;
};

window.deleteSocialPost = function(postId) {
    window.showConfirmModal(() => {
        const board = boards.find(b => b.id === activeBoardId);
        if (!board) return;
        
        const idx = board.cards.findIndex(c => c.id === postId);
        if (idx > -1) {
            board.cards.splice(idx, 1);
            saveState();
            render();
            
            if (window.currentEditingSocialPostId === postId) {
                // If we deleted the post we were currently viewing, empty the modal
                window.openCreatePostModal(null);
            } else {
                // If we deleted another post from the sidebar, refresh the sidebar
                window.openCreatePostModal(window.currentEditingSocialPostId);
            }
        }
    }, "حذف المنشور", "هل أنت متأكد من رغبتك في حذف هذا المنشور؟ لا يمكن التراجع عن هذا الإجراء.");
};

if(document) document.addEventListener('DOMContentLoaded', () => {
    const gallery = document.getElementById('smMediaGallery');
    if (gallery && typeof Sortable !== 'undefined') {
        new Sortable(gallery, {
            animation: 150,
            onEnd: function() {
                if (typeof window.reindexMediaBadges === 'function') {
                    window.reindexMediaBadges();
                }
                
                // Immediately auto-save if editing so order is preserved
                if (typeof window.saveSocialDraft === 'function' && window.currentEditingSocialPostId) {
                    window.saveSocialDraft(true);
                }
            }
        });
    }
});

// Automatically expire card checks older than 24 hours (86400000 ms)
setInterval(() => {
    if (typeof activeBoard !== 'undefined' && activeBoard && activeBoard.cardChecks) {
        let changed = false;
        const now = Date.now();
        for (const cardId in activeBoard.cardChecks) {
            if (now - activeBoard.cardChecks[cardId] >= 24 * 60 * 60 * 1000) {
                delete activeBoard.cardChecks[cardId];
                changed = true;
            }
        }
        if (changed) {
            saveState();
            render();
        }
    }
}, 60000);

window.agentPreviewHiddenLists = window.agentPreviewHiddenLists || [];
window.agentPreviewCurrentFilter = 'all';

window.toggleTrackerMaster = function(event, type) {
    const activeBoard = boards.find(b => b.id === activeBoardId);
    if (!activeBoard) return;
    
    if (!activeBoard.agentPreviewHiddenTrackers) activeBoard.agentPreviewHiddenTrackers = [];
    
    if (event.target.checked) {
        activeBoard.agentPreviewHiddenTrackers = activeBoard.agentPreviewHiddenTrackers.filter(t => t !== type);
    } else {
        if (!activeBoard.agentPreviewHiddenTrackers.includes(type)) {
            activeBoard.agentPreviewHiddenTrackers.push(type);
        }
    }
    
    saveState();
    window.renderAgentPreview();
};

window.renderAgentPreview = function(filter = window.agentPreviewCurrentFilter) {
    window.agentPreviewCurrentFilter = filter;
    // Update active tab styling
    document.querySelectorAll('.agent-filter-btn').forEach(btn => {
        btn.classList.remove('active');
        const text = btn.innerText.replace('⚙️', '').trim();
        if (text.toLowerCase() === 'all' && filter === 'all') btn.classList.add('active');
        if (text === 'Trello Tracker' && filter === 'trello') btn.classList.add('active');
        if (text === 'Trello Tracker 3' && filter === 'trello3') btn.classList.add('active');
        if (text === 'Ads Tracker' && filter === 'ads') btn.classList.add('active');
    });

    const activeBoard = boards.find(b => b.id === activeBoardId);
    if (activeBoard) {
        ['trello', 'trello3', 'ads'].forEach(t => {
            const cb = document.getElementById('trackerToggle-' + t);
            if (cb) {
                cb.checked = !(activeBoard.agentPreviewHiddenTrackers && activeBoard.agentPreviewHiddenTrackers.includes(t));
            }
        });
    }

    const container = document.getElementById('agentPreviewCardsContainer');
    if (!container) return;
    container.innerHTML = '';

    if (!activeBoard || !activeBoard.lists) {
        container.innerHTML = '<p style="color: #64748b;">No board found.</p>';
        return;
    }

    const cardsToDisplay = [];
    const sortedLists = [...activeBoard.lists].sort((a, b) => (a.trelloListPos || Number.MAX_VALUE) - (b.trelloListPos || Number.MAX_VALUE));
    
    sortedLists.forEach(list => {
        const type = list.trackerType;
        if (!type) return;

        if (activeBoard.agentPreviewHiddenTrackers && activeBoard.agentPreviewHiddenTrackers.includes(type)) {
            return;
        }

        let shouldInclude = false;
        if (filter === 'all' && (type === 'trello' || type === 'trello3' || type === 'ads')) {
            shouldInclude = true;
        } else if (filter === 'trello' && type === 'trello') {
            shouldInclude = true;
        } else if (filter === 'trello3' && type === 'trello3') {
            shouldInclude = true;
        } else if (filter === 'ads' && type === 'ads') {
            shouldInclude = true;
        }

        if (shouldInclude && list.cards) {
            if (activeBoard.agentPreviewHiddenLists && activeBoard.agentPreviewHiddenLists.includes(list.id)) {
                return; // Skip hidden list
            }
            list.cards.forEach(card => {
                cardsToDisplay.push({
                    card: card,
                    listName: list.title,
                    type: type
                });
            });
        }
    });

    if (cardsToDisplay.length === 0) {
        container.innerHTML = '<p style="color: #64748b; font-size: 16px;">No stores found for this filter.</p>';
        return;
    }

    cardsToDisplay.forEach(item => {
        const cardDiv = document.createElement('div');
        cardDiv.className = 'agent-preview-card';
        
        const topRow = document.createElement('div');
        topRow.style.display = 'flex';
        topRow.style.justifyContent = 'space-between';
        topRow.style.alignItems = 'flex-start';
        topRow.style.gap = '8px';
        
        const titleEl = document.createElement('p');
        titleEl.className = 'agent-preview-card-title';
        titleEl.style.margin = '0';
        titleEl.innerText = item.card.title || 'Unnamed Store';
        
        const playBtn = document.createElement('button');
        playBtn.className = 'icon-btn';
        playBtn.innerHTML = '▶';
        playBtn.style.background = '#10b981';
        playBtn.style.color = 'white';
        playBtn.style.border = 'none';
        playBtn.style.borderRadius = '50%';
        playBtn.style.width = '24px';
        playBtn.style.height = '24px';
        playBtn.style.display = 'none'; // hidden by default
        playBtn.style.alignItems = 'center';
        playBtn.style.justifyContent = 'center';
        playBtn.style.cursor = 'pointer';
        playBtn.style.fontSize = '10px';
        playBtn.style.flexShrink = '0';
        playBtn.style.transition = 'transform 0.2s, background 0.2s';
        playBtn.title = 'Start Agent';
        
        playBtn.onmouseover = () => playBtn.style.transform = 'scale(1.1)';
        playBtn.onmouseout = () => playBtn.style.transform = 'scale(1)';
        playBtn.onclick = (e) => {
            e.stopPropagation();
            if (window.startAgentExecution) {
                const activeBoard = boards.find(b => b.id === activeBoardId) || {};
                window.startAgentExecution(item.card, activeBoard.agentDescription || '', activeBoard.agentRules || []);
            } else {
                alert("Agent executor is not loaded yet.");
            }
        };
        
        topRow.appendChild(titleEl);
        topRow.appendChild(playBtn);
        
        let typeText = '';
        if (item.type === 'trello') typeText = 'Trello Tracker';
        if (item.type === 'trello3') typeText = 'Trello Tracker 3';
        if (item.type === 'ads') typeText = 'Ads Tracker';
        
        const bottomRow = document.createElement('div');
        bottomRow.style.display = 'flex';
        bottomRow.style.justifyContent = 'space-between';
        bottomRow.style.alignItems = 'center';
        bottomRow.style.marginTop = '12px';
        
        const badgeEl = document.createElement('span');
        badgeEl.className = 'agent-preview-card-badge';
        badgeEl.innerText = typeText;
        
        const websiteBtn = document.createElement('button');
        websiteBtn.className = 'icon-btn';
        websiteBtn.style.padding = '4px 8px';
        websiteBtn.style.fontSize = '12px';
        websiteBtn.style.borderRadius = '4px';
        websiteBtn.style.transition = 'all 0.2s';
        
        const updateWebsiteBtn = () => {
            if (item.card.agentWebsite) {
                websiteBtn.innerHTML = '🔗 Website';
                websiteBtn.style.color = '#3b82f6';
                websiteBtn.style.border = '1px solid transparent';
                websiteBtn.style.background = '#eff6ff';
                websiteBtn.title = item.card.agentWebsite;
                playBtn.style.display = 'flex';
            } else {
                websiteBtn.innerHTML = '➕ Add Website';
                websiteBtn.style.color = '#64748b';
                websiteBtn.style.border = '1px dashed #cbd5e1';
                websiteBtn.style.background = 'transparent';
                websiteBtn.title = 'Assign a website';
                playBtn.style.display = 'none';
            }
        };
        updateWebsiteBtn();
        
        websiteBtn.onclick = (e) => {
            e.stopPropagation();
            const modal = document.getElementById('websitePromptModal');
            const input = document.getElementById('websitePromptInput');
            const title = document.getElementById('websitePromptTitle');
            const saveBtn = document.getElementById('websitePromptSaveBtn');
            
            title.innerText = item.card.title || 'Assign Website';
            input.value = item.card.agentWebsite || '';
            
            // Clean up old listeners
            const newSaveBtn = saveBtn.cloneNode(true);
            saveBtn.parentNode.replaceChild(newSaveBtn, saveBtn);
            
            newSaveBtn.onclick = () => {
                const url = input.value.trim();
                if (url) {
                    let domainToCheck = url.replace(/^https?:\/\//, '').split('/')[0];
                    if (!domainToCheck.includes('.') || domainToCheck.includes(' ') || !/\.[a-zA-Z]{2,}$/.test(domainToCheck)) {
                        alert("Please enter a valid website domain (e.g., store.com)");
                        return;
                    }
                }
                
                const currentBoard = boards.find(b => b.id === activeBoardId);
                if (currentBoard) {
                    for (const l of currentBoard.lists) {
                        const liveCard = l.cards.find(c => c.id === item.card.id);
                        if (liveCard) {
                            liveCard.agentWebsite = url;
                            break;
                        }
                    }
                }
                
                item.card.agentWebsite = url;
                saveState();
                updateWebsiteBtn();
                modal.classList.remove('active');
            };
            
            input.onkeydown = (e) => {
                if (e.key === 'Enter') newSaveBtn.click();
            };
            
            modal.classList.add('active');
            setTimeout(() => input.focus(), 100);
        };
        
        bottomRow.appendChild(badgeEl);
        bottomRow.appendChild(websiteBtn);
        cardDiv.appendChild(topRow);
        cardDiv.appendChild(bottomRow);
        
        container.appendChild(cardDiv);
    });
};

window.openAgentPreviewFilter = function(e, type) {
    e.stopPropagation(); // Prevent tab switch
    const modal = document.getElementById('agentPreviewListFilterModal');
    if (!modal) return;
    
    const container = document.getElementById('agentPreviewFilterListContainer');
    container.innerHTML = '';
    
    const activeBoard = boards.find(b => b.id === activeBoardId);
    if (!activeBoard || !activeBoard.lists) return;
    
    if (!activeBoard.agentPreviewHiddenLists) {
        activeBoard.agentPreviewHiddenLists = [];
    }
    
    let matchedLists = activeBoard.lists.filter(l => l.trackerType === type);
    matchedLists.sort((a, b) => (a.trelloListPos || Number.MAX_VALUE) - (b.trelloListPos || Number.MAX_VALUE));
    
    if (matchedLists.length === 0) {
        container.innerHTML = '<p style="color: #64748b;">No lists found.</p>';
    } else {
        matchedLists.forEach(list => {
            const label = document.createElement('label');
            label.style.display = 'flex';
            label.style.alignItems = 'center';
            label.style.gap = '8px';
            label.style.cursor = 'pointer';
            
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = !activeBoard.agentPreviewHiddenLists.includes(list.id);
            
            checkbox.onchange = (ev) => {
                if (ev.target.checked) {
                    activeBoard.agentPreviewHiddenLists = activeBoard.agentPreviewHiddenLists.filter(id => id !== list.id);
                } else {
                    if (!activeBoard.agentPreviewHiddenLists.includes(list.id)) {
                        activeBoard.agentPreviewHiddenLists.push(list.id);
                    }
                }
                saveState();
                window.renderAgentPreview();
            };
            
            const span = document.createElement('span');
            span.innerText = list.title || 'Unnamed List';
            
            label.appendChild(checkbox);
            label.appendChild(span);
            container.appendChild(label);
        });
        
        const saveBtn = document.createElement('button');
        saveBtn.innerText = 'Save & Close';
        saveBtn.style.marginTop = '16px';
        saveBtn.style.padding = '8px 16px';
        saveBtn.style.background = '#3b82f6';
        saveBtn.style.color = 'white';
        saveBtn.style.border = 'none';
        saveBtn.style.borderRadius = '6px';
        saveBtn.style.cursor = 'pointer';
        saveBtn.style.fontWeight = '500';
        saveBtn.onclick = () => {
            modal.classList.remove('active');
        };
        container.appendChild(saveBtn);
    }
    
    modal.classList.add('active');
};

window.openAgentRules = function() {
    const modal = document.getElementById('agentRulesModal');
    if (!modal) return;
    modal.classList.add('active');
    window.renderAgentRules();
};

window.renderAgentRules = function(focusIndex = -1) {
    const container = document.getElementById('agentRulesContainer');
    if (!container) return;
    container.innerHTML = '';
    
    const activeBoard = boards.find(b => b.id === activeBoardId);
    if (!activeBoard) return;
    
    const descInput = document.getElementById('agentDescriptionInput');
    if (descInput) {
        // Only update value if it's not currently focused, to prevent cursor jumping
        if (document.activeElement !== descInput) {
            descInput.value = activeBoard.agentDescription || '';
        }
        descInput.oninput = (e) => {
            activeBoard.agentDescription = e.target.value;
            saveState();
        };
    }
    
    if (!activeBoard.agentRules) activeBoard.agentRules = [];
    
    const renderInput = (rule, index, isNew) => {
        const wrap = document.createElement('div');
        wrap.style.display = 'flex';
        wrap.style.gap = '8px';
        
        const input = document.createElement('input');
        input.type = 'text';
        input.value = rule || '';
        input.placeholder = isNew ? 'Add a new rule...' : 'e.g. Check if "Add to Cart" is visible';
        input.style.flex = '1';
        input.style.padding = '10px';
        input.style.borderRadius = '6px';
        input.style.border = '1px solid #cbd5e1';
        input.style.outline = 'none';
        
        input.onfocus = () => {
            input.style.borderColor = '#3b82f6';
            input.style.boxShadow = '0 0 0 2px rgba(59,130,246,0.1)';
        };
        input.onblur = (e) => {
            input.style.borderColor = '#cbd5e1';
            input.style.boxShadow = 'none';
            if (!isNew && !e.target.value.trim()) {
                activeBoard.agentRules.splice(index, 1);
                saveState();
                window.renderAgentRules();
            }
        };
        
        input.oninput = (e) => {
            if (isNew) {
                if (e.target.value.trim()) {
                    activeBoard.agentRules.push(e.target.value);
                    saveState();
                    window.renderAgentRules(activeBoard.agentRules.length - 1);
                }
            } else {
                activeBoard.agentRules[index] = e.target.value;
                saveState();
            }
        };
        
        wrap.appendChild(input);
        container.appendChild(wrap);
        
        if (focusIndex === index && !isNew) {
            setTimeout(() => {
                input.focus();
                const val = input.value;
                input.value = '';
                input.value = val;
            }, 10);
        }
    };
    
    activeBoard.agentRules.forEach((rule, index) => renderInput(rule, index, false));
    renderInput('', -1, true); // Always render one empty box at the end
};

window.startAgent = function() {
    // Placeholder logic for starting the agent
    alert("The Agent has started! It will begin checking the websites based on your rules.");
};

document.addEventListener('DOMContentLoaded', () => {
    initFirebaseSync();
});


// White Screen: a blank white page on top of the board, in the same tab.
// It lives on <body>, so the board re-rendering every few seconds never closes it.
// The White Screen numbers use IBM Plex Sans Arabic: load it with the page, so opening the screen never waits for it and swaps the font mid-draw
try {
    if (document.fonts && document.fonts.load) ['400', '500', '700'].forEach(w => document.fonts.load(`${w} 24px "IBM Plex Sans Arabic"`, 'وصل هذا الشهر ريال 0123456789,').catch(() => {}));
} catch (e) { /* old browser: the font loads when the screen opens */ }
// Chrome with many tabs open sometimes leaves the lower part of a fresh draw blank (2026-12-03, half the card was white).
// Once the fonts are in, move the screen by one pixel and back over two frames, so Chrome draws it all again.
window.__wsRedraw = function() {
    const ov = document.getElementById('white-screen-overlay');
    if (!ov || !ov.classList.contains('active')) return;
    const go = () => requestAnimationFrame(() => {
        if (!ov.isConnected) return;
        const t = ov.scrollTop;
        ov.style.transform = 'translateZ(0)';
        ov.scrollTop = t + 1;
        requestAnimationFrame(() => { ov.style.transform = ''; ov.scrollTop = t; });
    });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(go); else go();
};
window.openWhiteScreen = function() {
    let ws = document.getElementById('white-screen-overlay');
    if (!ws) {
        ws = document.createElement('div');
        ws.id = 'white-screen-overlay';
        ws.className = 'white-screen-overlay';
        const closeBtn = document.createElement('button');
        closeBtn.className = 'white-screen-close';
        closeBtn.title = 'Close';
        closeBtn.textContent = '×';
        closeBtn.onclick = () => window.closeWhiteScreen();
        ws.appendChild(closeBtn);
        const content = document.createElement('div');
        content.className = 'ws-content';
        ws.appendChild(content);
        document.body.appendChild(ws);
    }
    ws.classList.add('active');
    document.body.classList.add('ws-open');
    window.loadClientReadiness(ws.querySelector('.ws-content'));
};

// Client readiness list: who deserves a paid monthly subscription (score out of 100).
// Data is written to Firebase "client_readiness" by scripts/client_readiness.py (Agent_Cloud).
window.loadClientReadiness = function(box) {
    if (!box) return;
    const el = (tag, cls, text) => {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text !== undefined) n.textContent = text;
        return n;
    };
    // The supervisor's voice notes about each client.
    // Firebase: client_voice_meta/<slug>/<id> (date, length, text once written) and client_voice_audio/<id> (the sound until it is written out).
    // scripts/client_voice_notes.py (Agent_Cloud) writes them out, saves them in the client's file, then removes the sound.
    window.__wsVoice = window.__wsVoice || {};
    window.__wsOpen = window.__wsOpen || new Set();
    const voiceFmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
    // A recording's state: empty (no words), done (handled: true, set by client_voice_notes.py reply --done), work (I replied but still on it), new (no reply yet)
    const voiceState = (n) => !n ? 'new' : n.status === 'empty' ? 'empty' : n.handled ? 'done' : n.reply ? 'work' : 'new';
    // One short line per recording: my short summary, else the first sentence of my reply
    const voiceGist = (n) => {
        if (n.short) return n.short;
        if (n.status === 'empty') return 'تسجيل قصير بدون كلام';
        if (n.reply) { const s = String(n.reply).split(/\n|\.\s/)[0]; return s.length > 90 ? s.slice(0, 88) + '…' : s; }
        return n.text ? 'انكتب كلامك، لسا ما رديت' : 'لسا ما انكتب';
    };
    const startRec = (c, repaint) => {
        if (window.__wsRec) return;
        if (!navigator.mediaDevices || !window.MediaRecorder) { alert('المتصفح ما يدعم التسجيل'); return; }
        navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
            const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(m => MediaRecorder.isTypeSupported(m)) || '';
            const rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
            const chunks = [];
            rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
            const state = { slug: c.slug, name: c.name || '', rec, stream, chunks, start: Date.now(), saving: false };
            window.__wsRec = state;
            rec.onstop = () => {
                stream.getTracks().forEach(t => t.stop());
                clearInterval(state.tick);
                clearTimeout(state.cap);
                const seconds = Math.round((Date.now() - state.start) / 1000);
                const blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' });
                if (seconds < 1 || !blob.size) { window.__wsRec = null; repaint(); return; }
                state.saving = true;
                repaint();
                const reader = new FileReader();
                reader.onload = () => {
                    const b64 = String(reader.result).split(',')[1] || '';
                    const ref = fdb.ref('client_voice_meta/' + c.slug).push();
                    const meta = { at: Date.now(), seconds, name: state.name, status: 'new' };
                    fdb.ref('client_voice_audio/' + ref.key).set({ slug: c.slug, mime: blob.type, data: b64, at: meta.at })
                        .then(() => ref.set(meta))
                        .then(() => {
                            window.__wsVoice[c.slug] = Object.assign({}, window.__wsVoice[c.slug] || {}, { [ref.key]: meta });
                            window.__wsRec = null;
                            window.__wsJustSaved = c.slug;
                            setTimeout(() => { if (window.__wsJustSaved === c.slug) { window.__wsJustSaved = null; repaint(); } }, 2500);
                            repaint();
                        })
                        .catch(err => { console.warn('voice save failed', err); window.__wsRec = null; alert('ما انحفظ التسجيل، جرّب مرة ثانية'); repaint(); });
                };
                reader.readAsDataURL(blob);
            };
            rec.start(1000);
            state.tick = setInterval(() => {
                const t = document.querySelector('.ws-mic.recording .ws-mic-time');
                if (t) t.textContent = voiceFmt((Date.now() - state.start) / 1000);
            }, 500);
            state.cap = setTimeout(() => { if (rec.state === 'recording') rec.stop(); }, 15 * 60 * 1000);
            repaint();
        }).catch(() => alert('اسمح للموقع يستخدم المايك من فوق جنب الرابط، وجرّب مرة ثانية'));
    };
    window.__wsStopRec = () => { const r = window.__wsRec; if (r && r.rec && r.rec.state === 'recording') r.rec.stop(); };

    const paint = (data, prices) => {
        const overlay = document.getElementById('white-screen-overlay');
        const keepScroll = overlay ? overlay.scrollTop : 0;
        box.innerHTML = '';
        const allClients = (data && Array.isArray(data.clients)) ? data.clients : [];
        prices = prices || {};
        const defaultMonthly = (data && data.totals && data.totals.default_monthly) || 1500;
        // The supervisor's own agreed price beats everything (saved in Firebase "client_prices", never overwritten by my updates)
        allClients.forEach(c => {
            const agreed = prices[c.slug];
            if (agreed && typeof agreed.monthly_sar === 'number') {
                c.pay = { amount: agreed.monthly_sar, source: 'agreed', note: 'اتفاقك معه' };
            }
        });
        // Clients we lost: kept at the bottom, not counted as clients anywhere
        const isLost = (c) => !!(prices[c.slug] && prices[c.slug].lost);
        const lostList = allClients.filter(isLost);
        const list = allClients.filter(c => !isLost(c));
        const levelOf = (score) => score >= 75 ? 'high' : score >= 50 ? 'mid' : 'low';

        const head = el('header', 'ws-head');
        head.appendChild(el('h1', 'ws-title', 'نكبّر دخل الشركة'));
        box.appendChild(head);

        // What we expect to collect at the end of the month
        const fmt = (n) => Number(n || 0).toLocaleString('en-US');
        // Subscribers' monthly payment, ticked one by one each month (Firebase company_sub_pay/<YYYY-MM>/<slug>); tracking starts Dec 2026
        const SUB_PAY_START = '2026-12';
        const monthKeyOf = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
        const nowMonthKey = monthKeyOf(new Date());
        const monthName = (key) => { const [y, m] = key.split('-').map(Number); try { return new Date(y, m - 1, 15).toLocaleDateString('ar-u-ca-gregory', { month: 'long' }); } catch (e) { return key; } };
        const subPay = window.__wsSubPay || {};
        const subPayNow = subPay[nowMonthKey] || {};
        // A subscriber whose payments start in a later month (client_prices/<slug>.starts = 'YYYY-MM', 2026-12-04: كويك فاير وان سباركس من يناير):
        // shown with the subscribers, but not counted in this month's payments and never «ما دفع» before that month
        const startsOf = (slug) => String((prices[slug] && prices[slug].starts) || '');
        const notStarted = (c) => { const s = startsOf(c.slug); return !!s && s > nowMonthKey; };
        // Earlier months (from the start) with no tick for this client = «ما دفع <الشهر>»
        const lateMonths = (slug) => {
            const out = [];
            const t = new Date();
            let d = new Date(t.getFullYear(), t.getMonth() - 1, 1);
            while (monthKeyOf(d) >= SUB_PAY_START && out.length < 12) {
                const k = monthKeyOf(d);
                if (!(subPay[k] || {})[slug] && !(startsOf(slug) && k < startsOf(slug))) out.push(k);
                d = new Date(d.getFullYear(), d.getMonth() - 1, 1);
            }
            return out.reverse();
        };
        const saveSubPay = (monthKey, c, on) => {
            const ref = fdb.ref('company_sub_pay/' + monthKey + '/' + c.slug);
            const rec = on ? { amount: (c.pay && c.pay.amount) || 0, paid_at: Date.now(), name: c.name || '' } : null;
            return (on ? ref.set(rec) : ref.remove()).then(() => {
                const m = Object.assign({}, (window.__wsSubPay || {})[monthKey]);
                if (on) m[c.slug] = rec; else delete m[c.slug];
                window.__wsSubPay = Object.assign({}, window.__wsSubPay, { [monthKey]: m });
                paint(data, prices);
            }).catch(err => { console.warn('sub pay save failed', err); alert('ما انحفظ، جرّب مرة ثانية'); });
        };
        let totals = null;
        if (data) {
            const paying = list.filter(c => c.pay && c.pay.amount > 0);
            const bySource = (k) => paying.filter(c => c.pay.source === k).length;
            totals = {
                month_sar: paying.reduce((sum, c) => sum + c.pay.amount, 0),
                paying: paying.length,
                from_agreed: bySource('agreed'),
                from_contract: bySource('contract'),
                from_default: bySource('default'),
                default_monthly: defaultMonthly,
            };
        }
        const isSubscriber = (c) => c.pay && c.pay.amount > 0 && (c.pay.source === 'agreed' || c.pay.source === 'contract');
        if (totals) {
            const subs = list.filter(isSubscriber);
            const subsNow = subs.filter(c => !notStarted(c));
            const subsLater = subs.filter(notStarted);
            const realSum = subsNow.reduce((sum, c) => sum + c.pay.amount, 0);
            const laterSum = subsLater.reduce((sum, c) => sum + c.pay.amount, 0);
            const money = el('div', 'ws-money-hero');
            // Money on its way (Firebase company_expected): «عليه» = owed now, «ممكن» = may pay. Only «عليه» fills the bar.
            const exp = window.__wsExpected || {};
            const openExp = Object.keys(exp).filter(k => exp[k] && (exp[k].status || 'open') === 'open')
                .sort((a, b) => (exp[b].sure ? 1 : 0) - (exp[a].sure ? 1 : 0) || (Number(exp[b].amount) || 0) - (Number(exp[a].amount) || 0));
            const sureSum = openExp.filter(k => exp[k].sure).reduce((s, k) => s + (Number(exp[k].amount) || 0), 0);
            const maybeSum = openExp.filter(k => !exp[k].sure).reduce((s, k) => s + (Number(exp[k].amount) || 0), 0);
            // «وصل هذا الشهر»: every payment marked «✓ دفع» since the 1st of this month, newest first; starts from zero each month by itself
            const monthStart = (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1).getTime(); })();
            const paidKeys = Object.keys(exp).filter(k => exp[k] && exp[k].status === 'paid' && Number(exp[k].paid_at) >= monthStart)
                .sort((a, b) => (Number(exp[b].paid_at) || 0) - (Number(exp[a].paid_at) || 0));
            const paidSum = paidKeys.reduce((s, k) => s + (Number(exp[k].amount) || 0), 0);
            const subPaidList = subs.filter(c => subPayNow[c.slug]);
            const subPaidSum = subPaidList.reduce((s, c) => s + (Number(subPayNow[c.slug].amount) || 0), 0);
            const arrivedSum = paidSum + subPaidSum;
            const nArrived = paidKeys.length + subPaidList.length;
            // The monthly income goal (Firebase company_goal), set by the supervisor with one tap
            const goal = Number(window.__wsGoal) || 0;
            const goalBox = el('div', 'ws-goal');
            const showGoalForm = () => {
                goalBox.innerHTML = '';
                const form = el('div', 'ws-goal-form');
                const input = el('input');
                input.type = 'number';
                input.min = '0';
                input.step = '1000';
                input.placeholder = 'المبلغ بالشهر';
                if (goal) input.value = String(goal);
                const save = el('button', 'ws-goal-save', 'حفظ');
                const cancel = el('button', 'ws-goal-cancel', 'إلغاء');
                [input, save, cancel].forEach(n => n.addEventListener('click', e => e.stopPropagation()));
                const doSave = () => {
                    const v = Math.max(0, Math.round(Number(input.value)));
                    if (!v) { input.focus(); return; }
                    save.disabled = true;
                    fdb.ref('company_goal').set({ monthly_sar: v, updated_at: Date.now() })
                        .then(() => { window.__wsGoal = v; paint(data, prices); })
                        .catch(err => { console.warn('goal save failed', err); save.disabled = false; alert('ما انحفظ، جرّب مرة ثانية'); });
                };
                save.addEventListener('click', doSave);
                cancel.addEventListener('click', () => paint(data, prices));
                input.addEventListener('keydown', e => { if (e.key === 'Enter') doSave(); if (e.key === 'Escape') { e.stopPropagation(); paint(data, prices); } });
                form.appendChild(el('span', 'ws-goal-ask', '🎯 هدفك كم بالشهر؟'));
                form.appendChild(input);
                form.appendChild(el('span', 'ws-goal-cur', 'ريال'));
                form.appendChild(save);
                form.appendChild(cancel);
                goalBox.appendChild(form);
                setTimeout(() => input.focus(), 0);
            };
            const stats = el('div', 'ws-big3');
            const mkStat = (label, value, sub, cls) => {
                const st = el('div', 'ws-big' + (cls ? ' ' + cls : ''));
                st.appendChild(el('div', 'ws-big-lab', label));
                st.appendChild(el('div', 'ws-big-num', fmt(value)));
                st.appendChild(el('div', 'ws-big-cur', 'ريال'));
                if (sub) st.appendChild(el('div', 'ws-big-sub', sub));
                return st;
            };
            const nPaid = nArrived;
            const sPaid = mkStat('✅ وصل هذا الشهر', arrivedSum, nPaid === 0 ? 'ما وصل شي للحين' : nPaid === 1 ? 'دفعة وحدة' : nPaid === 2 ? 'دفعتين' : nPaid <= 10 ? `${nPaid} دفعات` : `${nPaid} دفعة`, 'paid');
            if (nPaid) {
                sPaid.title = 'اضغط وشوف مين دفع';
                sPaid.addEventListener('click', (e) => {
                    e.stopPropagation();
                    window.__wsShowExp = true; window.__wsShowPaid = true; window.__wsPaidAnim = true;
                    paint(data, prices);
                    setTimeout(() => { const b = document.querySelector('.ws-exp-paidhead'); if (b) b.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 60);
                });
            }
            stats.appendChild(sPaid);
            const laterNote = subsLater.length ? ` · و${subsLater.length} يبدون ${monthName(startsOf(subsLater[0].slug))} بـ ${fmt(laterSum)}` : '';
            stats.appendChild(mkStat('الاشتراكات بالشهر', realSum, `${subsNow.length} يدفعون من ${list.length} عميل${laterNote}`, 'subs'));
            if (goal > 0) {
                const left = Math.max(0, goal - arrivedSum);
                const sGoal = mkStat('🎯 الهدف', goal, left > 0 ? `باقي ${fmt(left)} هذا الشهر` : 'وصلت هدفك هذا الشهر 🎉', 'goal');
                const edit = el('button', 'ws-goal-edit', '✎');
                edit.title = 'غيّر الهدف';
                edit.addEventListener('click', (e) => { e.stopPropagation(); showGoalForm(); });
                sGoal.querySelector('.ws-big-lab').appendChild(edit);
                stats.appendChild(sGoal);
            } else {
                const sGoal = el('div', 'ws-big goal');
                const setBtn0 = el('button', 'ws-goal-set', '🎯 حط هدف الدخل بالشهر');
                setBtn0.addEventListener('click', (e) => { e.stopPropagation(); showGoalForm(); });
                sGoal.appendChild(setBtn0);
                stats.appendChild(sGoal);
            }
            money.appendChild(stats);
            if (goal > 0) {
                const gb = el('div', 'ws-goal-bar');
                const gf = el('div', 'ws-goal-fill');
                const darkPct = Math.min(100, Math.round(arrivedSum / goal * 100));
                const lightPct = Math.max(0, Math.min(100 - darkPct, Math.round(sureSum / goal * 100)));
                const prevBar = window.__wsBarPrev || { dark: darkPct, light: lightPct };
                gf.style.width = prevBar.dark + '%';
                gb.appendChild(gf);
                const gf2 = el('div', 'ws-goal-fill2');
                gf2.style.width = prevBar.light + '%';
                gb.appendChild(gf2);
                window.__wsBarPrev = { dark: darkPct, light: lightPct };
                if (lightPct === 0) gb.classList.add('no-light');
                requestAnimationFrame(() => requestAnimationFrame(() => { gf.style.width = darkPct + '%'; gf2.style.width = lightPct + '%'; }));
                goalBox.appendChild(gb);
            }
            money.appendChild(goalBox);
            const ex = el('div', 'ws-exp');
            const showExp = !!window.__wsShowExp;
            const exHead = el('button', 'ws-exp-head');
            exHead.appendChild(el('span', '', '💰 فلوس جاية: '));
            exHead.appendChild(el('span', 'ws-exp-sure', `${fmt(sureSum)} عليهم`));
            exHead.appendChild(el('span', '', ' · '));
            exHead.appendChild(el('span', 'ws-exp-maybe', `${fmt(maybeSum)} ممكن`));
            exHead.appendChild(el('span', 'ws-exp-arrow', showExp ? ' ▴' : ' ▾'));
            exHead.addEventListener('click', (e) => { e.stopPropagation(); window.__wsShowExp = !showExp; window.__wsExpAnim = !showExp; paint(data, prices); });
            ex.appendChild(exHead);
            // Undo the last «✓ دفع» or «✕»: stays until he closes it with ✕ (kept a day in this browser)
            const readUndo = () => {
                if (window.__wsUndo !== undefined) return window.__wsUndo;
                try { const u = JSON.parse(localStorage.getItem('ws_undo') || 'null'); return (u && Date.now() - u.at < 86400000) ? u : null; } catch (e) { return null; }
            };
            const writeUndo = (u) => { window.__wsUndo = u; window.__wsUndoNew = !!u; try { if (u) localStorage.setItem('ws_undo', JSON.stringify(u)); else localStorage.removeItem('ws_undo'); } catch (e) { /* no storage: keep it for this visit only */ } };
            const undo = readUndo();
            if (undo && exp[undo.key] && (exp[undo.key].status || 'open') !== 'open') {
                const ub = el('div', 'ws-undo' + (window.__wsUndoNew ? ' pop' : ''));
                window.__wsUndoNew = false;
                ub.appendChild(el('span', 'ws-undo-text', undo.action === 'paid' ? `حطيت «${undo.name}» دفع${Number(undo.amount) > 0 ? ' ' + fmt(undo.amount) + ' ريال' : ''}` : `شلت «${undo.name}» من القائمة`));
                const ubtn = el('button', 'ws-undo-btn', '↩ تراجع');
                ubtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    ubtn.disabled = true;
                    fdb.ref('company_expected/' + undo.key).update({ status: 'open', paid_at: null, dropped_at: null })
                        .then(() => {
                            const cur = Object.assign({}, (window.__wsExpected || {})[undo.key], { status: 'open' });
                            delete cur.paid_at;
                            delete cur.dropped_at;
                            window.__wsExpected = Object.assign({}, window.__wsExpected, { [undo.key]: cur });
                            window.__wsArrive = undo.key;
                            ub.classList.add('out');
                            setTimeout(() => { writeUndo(null); paint(data, prices); }, 230);
                        })
                        .catch(err => { console.warn('undo failed', err); ubtn.disabled = false; alert('ما رجع، جرّب مرة ثانية'); });
                });
                const ux = el('button', 'ws-undo-x', '✕');
                ux.title = 'سكّر';
                ux.addEventListener('click', (e) => { e.stopPropagation(); ub.classList.add('out'); setTimeout(() => { writeUndo(null); paint(data, prices); }, 230); });
                ub.appendChild(ubtn);
                ub.appendChild(ux);
                ex.appendChild(ub);
            }
            if (showExp) {
                const list = el('div', 'ws-exp-list' + (window.__wsExpAnim ? ' ws-exp-list-anim' : ''));
                window.__wsExpAnim = false;
                const saveExp = (key, patch) => fdb.ref('company_expected/' + key).update(patch)
                    .then(() => { window.__wsExpected = Object.assign({}, window.__wsExpected, { [key]: Object.assign({}, (window.__wsExpected || {})[key], patch) }); paint(data, prices); })
                    .catch(err => { console.warn('expected save failed', err); alert('ما انحفظ، جرّب مرة ثانية'); paint(data, prices); });
                // One client = one block (2026-12-01: «عميل واحد بلاقيه أكثر من مرة… بيعور لي دماغي»).
                // Payments of the same client sit under its name; the note is always on its own line under the title.
                const splitName = (n) => {
                    const parts = String(n || '').trim().split(/\s+·\s+|:\s+/);
                    return { base: (parts[0] || '').trim(), part: parts.slice(1).join(' · ').trim() };
                };
                // «بعدين» box (2026-12-02: «حط خانة للمكان اللي هو مش الآن… بضغط عليها لو بدي أشوفه وشيلها من هون»):
                // a payment that is not due yet (later: true) leaves the main list and waits in a folded box under it.
                const nowKeys = openExp.filter(k => !exp[k].later);
                const laterKeys = openExp.filter(k => exp[k].later);
                const renderGroups = (keysList, target, isLater) => {
                const groupsMap = new Map();
                keysList.forEach(k => {
                    const g = splitName(exp[k].name).base.replace(/\s+/g, ' ');
                    if (!groupsMap.has(g)) groupsMap.set(g, []);
                    groupsMap.get(g).push(k);
                });
                groupsMap.forEach((keys, gname) => {
                const multi = keys.length > 1;
                if (multi) keys.sort((a, b) => (exp[b].sure ? 1 : 0) - (exp[a].sure ? 1 : 0) || (a < b ? -1 : a > b ? 1 : 0));
                const grp = el('div', 'ws-exp-group' + (multi ? ' multi' : ''));
                if (multi) grp.appendChild(el('div', 'ws-exp-gname', gname));
                keys.forEach(k => {
                    const it = exp[k];
                    const r = el('div', 'ws-exp-row' + (window.__wsArrive === k ? ' arriving' : ''));
                    let title = it.name || '';
                    let noteText = it.note || '';
                    if (multi) {
                        title = splitName(it.name).part;
                        if (!title && noteText) { title = noteText; noteText = ''; }
                        if (!title) title = it.monthly ? 'كل شهر' : 'الدفعة';
                    }
                    const nm = el('div', 'ws-exp-name');
                    nm.appendChild(el('div', 'ws-exp-title', title));
                    if (noteText) nm.appendChild(el('div', 'ws-exp-note', noteText));
                    r.appendChild(nm);
                    // Amount: tap to type or change it (some names go in before the price is known)
                    const hasAmt = Number(it.amount) > 0;
                    const amtEl = el('div', 'ws-exp-amt' + (hasAmt ? '' : ' empty'), hasAmt ? `${fmt(it.amount)} ريال${it.monthly ? ' بالشهر' : ''}` : 'حط المبلغ');
                    amtEl.appendChild(el('span', 'ws-exp-amt-pen', ' ✎'));
                    amtEl.title = 'اضغط وحط المبلغ';
                    amtEl.addEventListener('click', (e) => {
                        e.stopPropagation();
                        if (amtEl.querySelector('input')) return;
                        amtEl.innerHTML = '';
                        amtEl.classList.add('editing');
                        const inp = el('input', 'ws-exp-amt-in');
                        inp.type = 'number'; inp.min = '0'; inp.step = '100';
                        inp.placeholder = 'المبلغ';
                        if (hasAmt) inp.value = String(it.amount);
                        const ok = el('button', 'ws-exp-amt-ok', 'حفظ');
                        const no = el('button', 'ws-exp-amt-no', '✕');
                        [inp, ok, no].forEach(n => n.addEventListener('click', ev => ev.stopPropagation()));
                        const doSave = () => {
                            const v = Math.max(0, Math.round(Number(inp.value) || 0));
                            ok.disabled = true;
                            saveExp(k, { amount: v });
                        };
                        ok.addEventListener('click', doSave);
                        no.addEventListener('click', () => paint(data, prices));
                        inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') doSave(); if (ev.key === 'Escape') { ev.stopPropagation(); paint(data, prices); } });
                        amtEl.appendChild(inp);
                        amtEl.appendChild(ok);
                        amtEl.appendChild(no);
                        setTimeout(() => inp.focus(), 0);
                    });
                    r.appendChild(amtEl);
                    const tag = el('button', 'ws-exp-tag ' + (it.sure ? 'sure' : 'maybe'), it.sure ? 'عليه' : 'ممكن');
                    tag.title = it.sure ? 'تبي تخليه «ممكن»؟ اضغط وبيسألك أول' : 'تبي تخليه «عليه»؟ اضغط وبيسألك أول';
                    // A tap never changes it by itself (2026-12-02: a wrong tap moved المجهلي to «ممكن»): it asks first, in place, and closes by itself after 6 seconds
                    tag.addEventListener('click', (e) => {
                        e.stopPropagation();
                        const to = it.sure ? 'ممكن' : 'عليه';
                        const ask = el('span', 'ws-exp-ask');
                        ask.appendChild(el('span', 'ws-exp-ask-q', `تخليه ${to}؟`));
                        const yes = el('button', 'ws-exp-ask-yes', 'أيوه');
                        const no = el('button', 'ws-exp-ask-no', 'لا');
                        let timer = null;
                        const close = () => { clearTimeout(timer); if (ask.isConnected) ask.replaceWith(tag); };
                        yes.addEventListener('click', (ev) => { ev.stopPropagation(); clearTimeout(timer); yes.disabled = true; saveExp(k, { sure: !it.sure }); });
                        no.addEventListener('click', (ev) => { ev.stopPropagation(); close(); });
                        ask.addEventListener('click', (ev) => ev.stopPropagation());
                        ask.appendChild(yes);
                        ask.appendChild(no);
                        tag.replaceWith(ask);
                        timer = setTimeout(close, 6000);
                    });
                    r.appendChild(tag);
                    const laterBtn = el('button', 'ws-exp-later', isLater ? '↩ الحين' : '⏳ بعدين');
                    laterBtn.title = isLater ? 'رجّعه فوق مع اللي موعدهم الحين' : 'مو موعده الحين: انقله لخانة بعدين';
                    laterBtn.addEventListener('click', (e) => { e.stopPropagation(); r.classList.add('leaving'); setTimeout(() => saveExp(k, { later: isLater ? null : true }), 320); });
                    r.appendChild(laterBtn);
                    const paidBtn = el('button', 'ws-exp-paid', '✓ دفع');
                    paidBtn.addEventListener('click', (e) => {
                        e.stopPropagation();
                        r.classList.add('leaving');
                        setTimeout(() => {
                            writeUndo({ key: k, name: it.name || '', amount: it.amount, action: 'paid', at: Date.now() });
                            saveExp(k, { status: 'paid', paid_at: Date.now() });
                        }, 320);
                    });
                    r.appendChild(paidBtn);
                    const drop = el('button', 'ws-exp-drop', '✕');
                    drop.title = 'شيله من القائمة';
                    drop.addEventListener('click', (e) => { e.stopPropagation(); if (confirm(`أشيل «${it.name}» من الفلوس الجاية؟`)) { r.classList.add('leaving'); setTimeout(() => { writeUndo({ key: k, name: it.name || '', amount: it.amount, action: 'dropped', at: Date.now() }); saveExp(k, { status: 'dropped', dropped_at: Date.now() }); }, 320); } });
                    r.appendChild(drop);
                    grp.appendChild(r);
                });
                target.appendChild(grp);
                });
                };
                renderGroups(nowKeys, list, false);
                if (!nowKeys.length) list.appendChild(el('div', 'ws-exp-empty', laterKeys.length ? 'ما فيه شي موعده الحين' : 'ما فيه فلوس جاية مسجلة'));
                if (laterKeys.length) {
                    const showLater = !!window.__wsShowLater;
                    const laterSum = laterKeys.reduce((s, k) => s + (Number(exp[k].amount) || 0), 0);
                    const lh = el('button', 'ws-exp-laterhead');
                    lh.appendChild(el('span', '', `⏳ بعدين (${laterKeys.length})`));
                    if (laterSum > 0) lh.appendChild(el('span', 'ws-exp-latersum', ` · ${fmt(laterSum)} ريال`));
                    lh.appendChild(el('span', 'ws-exp-arrow', showLater ? ' ▴' : ' ▾'));
                    lh.title = showLater ? 'سكّر' : 'افتح اللي مو موعدهم الحين';
                    lh.addEventListener('click', (e) => { e.stopPropagation(); window.__wsShowLater = !showLater; window.__wsLaterAnim = !showLater; paint(data, prices); });
                    list.appendChild(lh);
                    if (showLater) {
                        const lbox = el('div', 'ws-exp-laterbox' + (window.__wsLaterAnim ? ' ws-exp-laterbox-anim' : ''));
                        renderGroups(laterKeys, lbox, true);
                        list.appendChild(lbox);
                    }
                    window.__wsLaterAnim = false;
                }
                // «وصل هذا الشهر» (2026-12-02: «نضيف اللي إجا هذا الشهر، يعني اللي دفعوا هذا الشهر»):
                // every payment marked «✓ دفع» since the 1st of this month, newest first; it starts from zero each month by itself.
                if (nArrived) {
                    const showPaid = !!window.__wsShowPaid;
                    const ph = el('button', 'ws-exp-laterhead ws-exp-paidhead');
                    ph.appendChild(el('span', '', `✅ وصل هذا الشهر (${nArrived})`));
                    if (arrivedSum > 0) ph.appendChild(el('span', 'ws-exp-paidsum', ` · ${fmt(arrivedSum)} ريال`));
                    ph.appendChild(el('span', 'ws-exp-arrow', showPaid ? ' ▴' : ' ▾'));
                    ph.title = showPaid ? 'سكّر' : 'افتح اللي دفعوا هذا الشهر';
                    ph.addEventListener('click', (e) => { e.stopPropagation(); window.__wsShowPaid = !showPaid; window.__wsPaidAnim = !showPaid; paint(data, prices); });
                    list.appendChild(ph);
                    if (showPaid) {
                        const pbox = el('div', 'ws-exp-laterbox ws-exp-paidbox' + (window.__wsPaidAnim ? ' ws-exp-laterbox-anim' : ''));
                        paidKeys.forEach(k => {
                            const it = exp[k];
                            const r = el('div', 'ws-exp-row');
                            const nm = el('div', 'ws-exp-name');
                            nm.appendChild(el('div', 'ws-exp-title', it.name || ''));
                            let day = '';
                            try { day = new Date(Number(it.paid_at)).toLocaleDateString('ar-u-ca-gregory-nu-latn', { day: 'numeric', month: 'long' }); } catch (e) { day = ''; }
                            if (day) nm.appendChild(el('div', 'ws-exp-note', `دفع ${day}`));
                            r.appendChild(nm);
                            r.appendChild(el('div', 'ws-exp-amt ws-exp-paidamt', Number(it.amount) > 0 ? `${fmt(it.amount)} ريال` : '-'));
                            const back = el('button', 'ws-exp-later', '↩ تراجع');
                            back.title = 'ما دفع: رجّعه للفلوس الجاية';
                            back.addEventListener('click', (e) => { e.stopPropagation(); r.classList.add('leaving'); setTimeout(() => { window.__wsArrive = k; saveExp(k, { status: 'open', paid_at: null }); }, 320); });
                            r.appendChild(back);
                            pbox.appendChild(r);
                        });
                        subPaidList.forEach(c => {
                            const r = el('div', 'ws-exp-row');
                            const nm = el('div', 'ws-exp-name');
                            nm.appendChild(el('div', 'ws-exp-title', c.name || c.slug || ''));
                            nm.appendChild(el('div', 'ws-exp-note', `اشتراك ${monthName(nowMonthKey)}`));
                            r.appendChild(nm);
                            const amt = Number(subPayNow[c.slug].amount) || 0;
                            r.appendChild(el('div', 'ws-exp-amt ws-exp-paidamt', amt > 0 ? `${fmt(amt)} ريال` : '-'));
                            const back = el('button', 'ws-exp-later', '↩ تراجع');
                            back.title = 'ما دفع اشتراك هذا الشهر';
                            back.addEventListener('click', (e) => { e.stopPropagation(); r.classList.add('leaving'); setTimeout(() => saveSubPay(nowMonthKey, c, false), 320); });
                            r.appendChild(back);
                            pbox.appendChild(r);
                        });
                        list.appendChild(pbox);
                    }
                    window.__wsPaidAnim = false;
                }
                // Add one: a single «＋ أضف» button that opens the boxes smoothly (who, how much, owed or maybe, monthly or once)
                if (!window.__wsAddOpen) {
                    const openAdd = el('button', 'ws-exp-addopen', '＋ أضف');
                    openAdd.addEventListener('click', (e) => { e.stopPropagation(); window.__wsAddOpen = true; window.__wsAddAnim = true; paint(data, prices); });
                    list.appendChild(openAdd);
                }
                const add = el('div', 'ws-exp-add' + (window.__wsAddAnim ? ' ws-exp-add-anim' : ''));
                const nIn = el('input', 'ws-exp-in-name'); nIn.placeholder = 'مين';
                const aIn = el('input', 'ws-exp-in-amt'); aIn.type = 'number'; aIn.min = '0'; aIn.step = '100'; aIn.placeholder = 'كم (لو تعرف)';
                const sSel = el('select');
                [['1', 'عليه'], ['0', 'ممكن']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; sSel.appendChild(o); });
                const mLab = el('label', 'ws-exp-monthly');
                const mIn = el('input'); mIn.type = 'checkbox';
                mLab.appendChild(mIn); mLab.appendChild(document.createTextNode(' كل شهر'));
                const lLab = el('label', 'ws-exp-monthly');
                const lIn = el('input'); lIn.type = 'checkbox';
                lLab.appendChild(lIn); lLab.appendChild(document.createTextNode(' بعدين'));
                const addBtn = el('button', 'ws-exp-addbtn', 'أضف');
                const closeAdd = el('button', 'ws-exp-addclose', '✕');
                closeAdd.title = 'سكّر';
                closeAdd.addEventListener('click', (e) => { e.stopPropagation(); add.classList.add('ws-exp-add-out'); setTimeout(() => { window.__wsAddOpen = false; paint(data, prices); }, 220); });
                [nIn, aIn, sSel, mLab, lLab, addBtn].forEach(n => n.addEventListener('click', e => e.stopPropagation()));
                addBtn.addEventListener('click', () => {
                    const amount = Math.max(0, Math.round(Number(aIn.value) || 0));
                    if (!nIn.value.trim()) { nIn.focus(); return; }
                    const ref = fdb.ref('company_expected').push();
                    const rec = { name: nIn.value.trim(), amount, sure: sSel.value === '1', monthly: mIn.checked, status: 'open', created_at: Date.now() };
                    if (lIn.checked) rec.later = true;
                    addBtn.disabled = true;
                    ref.set(rec)
                        .then(() => { window.__wsExpected = Object.assign({}, window.__wsExpected, { [ref.key]: rec }); window.__wsArrive = ref.key; window.__wsAddOpen = false; paint(data, prices); })
                        .catch(err => { console.warn('expected add failed', err); addBtn.disabled = false; alert('ما انحفظ، جرّب مرة ثانية'); });
                });
                [nIn, aIn, sSel, mLab, lLab, addBtn, closeAdd].forEach(n => add.appendChild(n));
                if (window.__wsAddOpen) {
                    list.appendChild(add);
                    if (window.__wsAddAnim) setTimeout(() => nIn.focus(), 60);
                }
                window.__wsAddAnim = false;
                ex.appendChild(list);
            }
            money.appendChild(ex);
            window.__wsArrive = null;
            box.appendChild(money);
        }

        if (!list.length) {
            box.appendChild(el('p', 'ws-empty', data ? 'ما فيه بيانات للحين.' : 'لحظة…'));
            return;
        }
        const byScore = (a, b) => (Number(b.score) || 0) - (Number(a.score) || 0);
        const TOP = 5;
        const subsList = list.filter(isSubscriber).sort(byScore);
        const others = list.filter(c => !isSubscriber(c)).sort(byScore);
        const showAll = !!window.__wsShowAll;
        const groups = [
            { title: `① اللي يدفعون (${subsList.length}) · نخليهم مبسوطين ونوصلهم 100%`, items: subsList, paying: true },
            { title: '② الأقرب يصيرون يدفعون', items: showAll ? others : others.slice(0, TOP), more: Math.max(0, others.length - TOP) },
        ];
        if (lostList.length && window.__wsShowLost) groups.push({ title: `خسرناهم (${lostList.length}) · ما ينحسبون من العملاء`, items: lostList.slice().sort(byScore), lost: true });

        const rows = el('div', 'ws-rows ws-compact');
        groups.forEach(group => {
        if (group.title) rows.appendChild(el('div', 'ws-group-title', group.title));
        if (group.paying && group.items.length) {
            const due = group.items.filter(c => !notStarted(c));
            const done = due.filter(c => subPayNow[c.slug]);
            const leftSum = due.filter(c => !subPayNow[c.slug]).reduce((s, c) => s + ((c.pay && c.pay.amount) || 0), 0);
            const mn = monthName(nowMonthKey);
            rows.appendChild(el('div', 'ws-subpay-sum' + (done.length === due.length ? ' all' : ''),
                done.length === due.length ? `كلهم دفعوا ${mn} 🎉` : `دفعوا ${mn}: ${done.length} من ${due.length} · باقي ${fmt(leftSum)} ريال`));
        }
        let rank = 0;
        group.items.forEach((c) => {
            const i = rank++;
            const score = Math.max(0, Math.min(100, Number(c.score) || 0));
            const level = levelOf(score);
            const row = el('section', 'ws-row' + (group.lost ? ' ws-row-lost' : ''));
            const lost = !!group.lost;

            const logo = el('div', 'ws-logo');
            if (c.logo) {
                const img = el('img');
                img.src = c.logo;
                img.alt = c.name || '';
                img.decoding = 'async';
                logo.appendChild(img);
            } else {
                logo.classList.add('ws-logo-empty');
                logo.textContent = (c.name || '?').trim().charAt(0);
            }
            row.appendChild(logo);

            // Name on the right, percentage on the left, then the reason, then one long bar under all of it
            const info = el('div', 'ws-info');
            const top = el('div', 'ws-top');
            const nameLine = el('div', 'ws-name');
            if (!group.paying) nameLine.appendChild(el('span', 'ws-rank', String(i + 1)));
            nameLine.appendChild(el('span', 'ws-name-text', c.name || c.slug || ''));
            const verdict = (window.__wsVerdict || {})[c.slug];
            const VERDICT_PILL = { yes: '✅ يستاهل يشترك', soon: '⏳ قريب', no: '❌ مو الحين' };
            if (!group.paying && verdict && VERDICT_PILL[verdict.verdict]) nameLine.appendChild(el('span', 'ws-vpill ws-vpill-' + verdict.verdict, VERDICT_PILL[verdict.verdict]));
            top.appendChild(nameLine);
            const right = el('div', 'ws-top-side');
            const pay = c.pay || { amount: 0, source: 'none' };
            const paying = isSubscriber(c);
            // Save the supervisor's price in "client_prices" and repaint (0 = does not pay)
            const savePrice = (v) => {
                const rec = { monthly_sar: v, updated_at: Date.now(), name: c.name || '' };
                return fdb.ref('client_prices/' + c.slug).set(rec)
                    .then(() => paint(data, Object.assign({}, prices, { [c.slug]: rec })))
                    .catch(err => { console.warn('price save failed', err); alert('ما انحفظ، جرّب مرة ثانية'); });
            };
            const payEl = el('div', 'ws-pay ws-pay-' + (paying ? 'agreed' : 'none'));
            if (paying && !lost) {
                payEl.appendChild(document.createTextNode(`${fmt(pay.amount)} ريال`));
                payEl.appendChild(el('span', 'ws-pay-edit', '✎'));
            } else {
                payEl.classList.add('ws-pay-hidden');
            }
            payEl.title = 'اضغط وغيّر المبلغ المتفق عليه';
            // Tap the amount: type the agreed monthly price and save (Enter = save, Esc = cancel)
            payEl.addEventListener('click', (ev) => {
                ev.stopPropagation();
                if (payEl.querySelector('input')) return;
                payEl.innerHTML = '';
                payEl.classList.add('ws-pay-editing');
                const input = el('input', 'ws-pay-input');
                input.type = 'number';
                input.min = '0';
                input.step = '50';
                input.value = pay.amount > 0 ? String(pay.amount) : '';
                input.placeholder = 'المبلغ بالشهر';
                const save = el('button', 'ws-pay-save', 'حفظ');
                const cancel = el('button', 'ws-pay-cancel', 'إلغاء');
                const reset = el('button', 'ws-pay-reset', 'رجّعه للأصل');
                [input, save, cancel, reset].forEach(n => n.addEventListener('click', e => e.stopPropagation()));
                const done = (newPrices) => paint(data, newPrices);
                const doSave = () => {
                    const v = Math.max(0, Math.round(Number(input.value)));
                    if (input.value === '' || isNaN(v)) { input.focus(); return; }
                    save.disabled = true;
                    savePrice(v).finally(() => { save.disabled = false; });
                };
                save.addEventListener('click', doSave);
                cancel.addEventListener('click', () => done(prices));
                reset.addEventListener('click', () => {
                    const next = Object.assign({}, prices);
                    delete next[c.slug];
                    fdb.ref('client_prices/' + c.slug).remove().then(() => {
                        // back to the automatic price from my update
                        const fresh = (window.__readinessOriginal || {})[c.slug];
                        if (fresh) c.pay = JSON.parse(JSON.stringify(fresh));
                        done(next);
                    });
                });
                input.addEventListener('keydown', e => {
                    if (e.key === 'Enter') doSave();
                    if (e.key === 'Escape') { e.stopPropagation(); done(prices); }
                });
                payEl.appendChild(input);
                payEl.appendChild(el('span', 'ws-pay-cur', 'ريال'));
                payEl.appendChild(save);
                payEl.appendChild(cancel);
                if (pay.source === 'agreed') payEl.appendChild(reset);
                setTimeout(() => input.focus(), 0);
            });
            // Mic: tap to record a note about this client, tap again to stop and save
            const notes = window.__wsVoice[c.slug] || {};
            // The number on the mic = recordings I have not finished yet (new, or replied but still working); a finished one leaves only the mic
            const noteCount = Object.keys(notes).filter(id => { const s = voiceState(notes[id]); return s === 'new' || s === 'work'; }).length;
            const recNow = window.__wsRec && window.__wsRec.slug === c.slug;
            const mic = el('button', 'ws-mic' + (recNow ? (window.__wsRec.saving ? ' saving' : ' recording') : '') + (window.__wsJustSaved === c.slug ? ' saved' : ''));
            if (recNow && window.__wsRec.saving) {
                mic.appendChild(el('span', 'ws-mic-label', 'يحفظ…'));
            } else if (recNow) {
                mic.appendChild(el('span', 'ws-mic-dot'));
                mic.appendChild(el('span', 'ws-mic-time', voiceFmt((Date.now() - window.__wsRec.start) / 1000)));
                mic.appendChild(el('span', 'ws-mic-label', 'إيقاف'));
            } else if (window.__wsJustSaved === c.slug) {
                mic.appendChild(el('span', 'ws-mic-label', '✓ انحفظ'));
            } else {
                mic.appendChild(el('span', 'ws-mic-icon', '🎙'));
                if (noteCount) mic.appendChild(el('span', 'ws-mic-count', String(noteCount)));
            }
            mic.title = recNow ? 'اضغط عشان توقف وتحفظ' : 'سجّل صوت عن هذا العميل';
            mic.addEventListener('click', (e) => {
                e.stopPropagation();
                if (recNow) { if (!window.__wsRec.saving) window.__wsStopRec(); return; }
                if (window.__wsRec) { alert('فيه تسجيل شغّال لعميل ثاني، وقّفه أول'); return; }
                startRec(c, () => paint(data, prices));
            });
            if (group.paying && !lost && notStarted(c)) {
                right.appendChild(el('span', 'ws-subpay starts', `يبدأ يدفع ${monthName(startsOf(c.slug))}`));
            } else if (group.paying && !lost) {
                const paidNow = !!subPayNow[c.slug];
                const mn = monthName(nowMonthKey);
                // Paid = the button goes away. Right after the tap: «↩ تراجع» for 10 seconds (in case of a wrong tap), then it fades out
                const just = window.__wsSubJust || (window.__wsSubJust = {});
                const until = Number(just[c.slug]) || 0;
                if (!paidNow) {
                    const mb = el('button', 'ws-subpay', `دفع ${mn}؟`);
                    mb.title = 'اضغط لما يوصل اشتراكه هذا الشهر';
                    mb.addEventListener('click', (e) => {
                        e.stopPropagation();
                        mb.disabled = true;
                        mb.classList.add('pressed');
                        just[c.slug] = Date.now() + 10000;
                        saveSubPay(nowMonthKey, c, true);
                    });
                    right.appendChild(mb);
                } else if (until > Date.now()) {
                    const secs = () => Math.max(0, Math.ceil((until - Date.now()) / 1000));
                    const ub = el('button', 'ws-subpay undo', `↩ تراجع ${secs()}`);
                    ub.title = 'ضغطت دفع بالغلط؟ اضغط هنا';
                    ub.addEventListener('click', (e) => { e.stopPropagation(); delete just[c.slug]; ub.disabled = true; saveSubPay(nowMonthKey, c, false); });
                    const tick = setInterval(() => {
                        if (!ub.isConnected || ub.disabled) { clearInterval(tick); return; }
                        const n = secs();
                        if (n > 0) { ub.textContent = `↩ تراجع ${n}`; return; }
                        clearInterval(tick);
                        delete just[c.slug];
                        ub.classList.add('gone');
                        setTimeout(() => ub.remove(), 450);
                    }, 250);
                    right.appendChild(ub);
                }
                lateMonths(c.slug).forEach(k => {
                    const lp = el('button', 'ws-subpay late', `ما دفع ${monthName(k)}`);
                    lp.title = 'اضغط لو دفع هذا الشهر';
                    lp.addEventListener('click', (e) => { e.stopPropagation(); if (confirm(`تسجّل إن ${c.name || ''} دفع ${monthName(k)}؟`)) saveSubPay(k, c, true); });
                    right.appendChild(lp);
                });
            }
            right.appendChild(mic);
            right.appendChild(payEl);
            // Pays / does not pay: one tap, right next to the price
            const toggle = el('div', 'ws-paytoggle');
            const yes = el('button', 'ws-pt-btn ws-pt-yes' + (paying && !lost ? ' active' : ''), 'يدفع');
            const no = el('button', 'ws-pt-btn ws-pt-no' + (!paying && !lost ? ' active' : ''), 'ما يدفع');
            const gone = el('button', 'ws-pt-btn ws-pt-lost' + (lost ? ' active' : ''), 'خسرناه');
            yes.addEventListener('click', (e) => {
                e.stopPropagation();
                if (paying && !lost) return;
                const orig = (window.__readinessOriginal || {})[c.slug];
                const guess = pay.amount > 0 ? pay.amount : (orig && orig.amount > 0 ? orig.amount : defaultMonthly);
                savePrice(guess);
            });
            no.addEventListener('click', (e) => { e.stopPropagation(); if (paying || lost) savePrice(0); });
            gone.addEventListener('click', (e) => {
                e.stopPropagation();
                if (lost) return;
                const rec = Object.assign({}, prices[c.slug] || {}, { lost: true, lost_at: Date.now(), name: c.name || '' });
                fdb.ref('client_prices/' + c.slug).set(rec)
                    .then(() => paint(data, Object.assign({}, prices, { [c.slug]: rec })))
                    .catch(err => { console.warn('lost save failed', err); alert('ما انحفظ، جرّب مرة ثانية'); });
            });
            toggle.appendChild(yes);
            toggle.appendChild(no);
            toggle.appendChild(gone);
            right.appendChild(el('div', 'ws-pct ws-pct-' + level, score + '%'));
            top.appendChild(right);
            info.appendChild(top);
            // One line only: the next step from my verdict
            if (verdict && verdict.next) {
                info.classList.add('has-next');
                info.appendChild(el('div', 'ws-next', 'الجاي: ' + verdict.next));
            }
            const bar = el('div', 'ws-bar');
            const fill = el('div', 'ws-fill ws-fill-' + level);
            fill.style.width = score + '%';
            bar.appendChild(fill);
            info.appendChild(bar);
            row.appendChild(info);

            // Tap the client: a short card like a game. 1) the next mission, 2) what earns the missing %, 3) his voices one line each, 4) the pay line at the bottom
            const detail = el('div', 'ws-detail ws-game');
            const parts = Array.isArray(c.breakdown) ? c.breakdown : [];
            const VERDICT_TAG = { yes: 'يستاهل يشترك ✅', soon: 'قريب ⏳', no: 'مو الحين ❌' };
            const mission = el('div', 'ws-mission ' + (verdict ? 'ws-mission-' + verdict.verdict : 'ws-mission-none'));
            const mtop = el('div', 'ws-mission-top');
            mtop.appendChild(el('span', 'ws-mission-lab', '🎯 الجاي'));
            if (verdict && VERDICT_TAG[verdict.verdict]) mtop.appendChild(el('span', 'ws-mission-tag', VERDICT_TAG[verdict.verdict]));
            mission.appendChild(mtop);
            if (verdict && verdict.next) {
                mission.appendChild(el('div', 'ws-mission-text', verdict.next));
                if (verdict.who) mission.appendChild(el('div', 'ws-mission-who', '👤 ' + verdict.who));
                if (verdict.why) {
                    const whyBtn = el('button', 'ws-mission-why', 'ليش؟');
                    whyBtn.addEventListener('click', (e) => { e.stopPropagation(); whyBtn.replaceWith(el('div', 'ws-mission-whytext', verdict.why)); });
                    mission.appendChild(whyBtn);
                }
            } else {
                mission.appendChild(el('div', 'ws-mission-text ws-mission-empty', 'لسا ما حكمت عليه. سجّل صوت عنه من 🎙 فوق'));
            }
            detail.appendChild(mission);

            // What is missing to reach 100%: each part one line with the % it brings, the full parts in one line
            const shortGap = (g) => {
                const m = String(g || '').match(/(\d+)\s*رسالة منه، فيها\s*(\d+)\s*مدح و(\d+)\s*شكوى/);
                if (m) return `${m[2]} مدح و${m[3]} شكوى في آخر شهر`;
                return String(g || '');
            };
            if (parts.length) {
                const missing = parts.filter(p => (Number(p.got) || 0) < (Number(p.max) || 0));
                const fullParts = parts.filter(p => (Number(p.max) || 0) && (Number(p.got) || 0) >= (Number(p.max) || 0));
                const q = el('div', 'ws-quest');
                q.appendChild(el('div', 'ws-quest-head', missing.length ? 'عشان يوصل 100%' : 'كامل 100% 🎉'));
                missing.forEach(p => {
                    const gain = (Number(p.max) || 0) - (Number(p.got) || 0);
                    const r = el('div', 'ws-quest-row');
                    r.appendChild(el('span', 'ws-quest-gain', `+${gain}%`));
                    const t = el('div', 'ws-quest-txt');
                    t.appendChild(el('div', 'ws-quest-label', p.label || ''));
                    const g = Array.isArray(p.gaps) ? p.gaps : [];
                    if (g.length) t.appendChild(el('div', 'ws-quest-gap', shortGap(g[0])));
                    r.appendChild(t);
                    q.appendChild(r);
                });
                if (fullParts.length) q.appendChild(el('div', 'ws-quest-done', '✅ كامل: ' + fullParts.map(p => p.label).join(' · ')));
                detail.appendChild(q);
            }

            // His voices: one line each (state + my short summary + date). Tap a line to read the full words and my reply
            const noteIds = Object.keys(notes).sort((a, b) => (notes[b].at || 0) - (notes[a].at || 0));
            if (noteIds.length) {
                const vopen = window.__wsVoiceOpen || (window.__wsVoiceOpen = new Set());
                const vbox = el('div', 'ws-vlist');
                vbox.appendChild(el('div', 'ws-vlist-title', '🎙 أصواتك عنه'));
                const ST = { done: '✓ خلص', work: '⏳ أشتغل عليه', new: '🆕 جديد', empty: '— فاضي' };
                noteIds.forEach(id => {
                    const n = notes[id];
                    const st = voiceState(n);
                    const item = el('div', 'ws-vrow ws-vrow-' + st + (vopen.has(id) ? ' open' : ''));
                    const line = el('button', 'ws-vrow-line');
                    line.appendChild(el('span', 'ws-vrow-st', ST[st]));
                    line.appendChild(el('span', 'ws-vrow-gist', voiceGist(n)));
                    const d = new Date(n.at || 0);
                    line.appendChild(el('span', 'ws-vrow-when', `${d.getDate()}-${d.getMonth() + 1} · ${voiceFmt(n.seconds || 0)}`));
                    line.addEventListener('click', (e) => {
                        e.stopPropagation();
                        if (vopen.has(id)) vopen.delete(id); else vopen.add(id);
                        item.classList.toggle('open');
                    });
                    item.appendChild(line);
                    const body = el('div', 'ws-vrow-body');
                    if (n.text && n.status !== 'empty') {
                        body.appendChild(el('div', 'ws-vrow-who', 'أنت قلت'));
                        body.appendChild(el('div', 'ws-vrow-said', n.text));
                    }
                    if (n.reply) {
                        body.appendChild(el('div', 'ws-vrow-who ws-vrow-who-me', 'ردي'));
                        body.appendChild(el('div', 'ws-vrow-reply', n.reply));
                    }
                    if (!n.text) {
                        const play = el('button', 'ws-voice-play', '▶ اسمعه');
                        play.addEventListener('click', (e) => {
                            e.stopPropagation();
                            play.disabled = true;
                            fdb.ref('client_voice_audio/' + id).once('value').then(sn => {
                                const a = sn.val();
                                if (!a || !a.data) { play.textContent = 'انكتب وانشال الصوت'; return; }
                                const audio = el('audio');
                                audio.controls = true;
                                audio.src = `data:${a.mime || 'audio/webm'};base64,${a.data}`;
                                audio.addEventListener('click', ev => ev.stopPropagation());
                                play.replaceWith(audio);
                                audio.play().catch(() => {});
                            });
                        });
                        body.appendChild(play);
                    }
                    item.appendChild(body);
                    vbox.appendChild(item);
                });
                detail.appendChild(vbox);
            }

            // Pay line + the «يدفع ولا لا؟» switch, small at the bottom
            const payRow = el('div', 'ws-detail-paytoggle ws-game-pay');
            if (c.pay) {
                payRow.appendChild(el('span', 'ws-game-paytext', c.pay.amount > 0
                    ? `💰 يدفع ${fmt(c.pay.amount)} ريال بالشهر`
                    : '💰 ' + (c.pay.note || 'لسا ما يدفع')));
            }
            payRow.appendChild(el('span', 'ws-detail-paylabel', 'يدفع ولا لا؟'));
            payRow.appendChild(toggle);
            detail.appendChild(payRow);
            row.appendChild(detail);
            if (window.__wsOpen.has(c.slug)) row.classList.add('open');
            row.addEventListener('click', () => {
                row.classList.toggle('open');
                if (row.classList.contains('open')) window.__wsOpen.add(c.slug); else window.__wsOpen.delete(c.slug);
            });

            rows.appendChild(row);
        });
        if (group.more) {
            const more = el('button', 'ws-more', showAll ? 'اخفِ الباقين' : `عرض الباقين (${group.more})`);
            more.addEventListener('click', (e) => { e.stopPropagation(); window.__wsShowAll = !showAll; paint(data, prices); });
            rows.appendChild(more);
        }
        });
        if (lostList.length) {
            const lb = el('button', 'ws-more ws-more-lost', window.__wsShowLost ? 'اخفِ اللي خسرناهم' : `خسرناهم (${lostList.length})`);
            lb.addEventListener('click', (e) => { e.stopPropagation(); window.__wsShowLost = !window.__wsShowLost; paint(data, prices); });
            rows.appendChild(lb);
        }
        box.appendChild(rows);
        if (overlay) overlay.scrollTop = keepScroll;
        window.__wsRedraw();
    };
    if (!box.dataset.loaded) paint(null);
    if (typeof fdb === 'undefined' || !fdb) return;
    Promise.all([fdb.ref('client_readiness').once('value'), fdb.ref('client_prices').once('value'), fdb.ref('client_voice_meta').once('value'), fdb.ref('client_verdict').once('value'), fdb.ref('company_goal').once('value'), fdb.ref('company_expected').once('value'), fdb.ref('company_sub_pay').once('value')]).then(([snap, pricesSnap, voiceSnap, verdictSnap, goalSnap, expSnap, subPaySnap]) => {
        box.dataset.loaded = '1';
        window.__wsSubPay = subPaySnap.val() || {};
        window.__wsExpected = expSnap.val() || {};
        window.__wsGoal = (goalSnap.val() || {}).monthly_sar || 0;
        window.__wsVoice = voiceSnap.val() || {};
        window.__wsVerdict = verdictSnap.val() || {};
        const data = snap.val();
        window.__readinessOriginal = {};
        ((data && data.clients) || []).forEach(c => { if (c && c.slug) window.__readinessOriginal[c.slug] = JSON.parse(JSON.stringify(c.pay || {})); });
        paint(data, pricesSnap.val() || {});
    }).catch(err => console.warn('client readiness load failed', err));
};

// While the White Screen is open and he leaves the tab, the board under it rests (not drawn), so on his return
// Chrome draws only the White Screen. It came back blank for seconds because the whole board was redrawn first (2026-12-01).
// The board comes back under the White Screen a moment after he returns, so closing stays as fast as before.
window.__wsRestTimer = null;
document.addEventListener('visibilitychange', () => {
    if (!document.body || !document.body.classList.contains('ws-open')) return;
    clearTimeout(window.__wsRestTimer);
    if (document.hidden) document.body.classList.add('ws-board-rest');
    else window.__wsRestTimer = setTimeout(() => document.body.classList.remove('ws-board-rest'), 1500);
});

window.closeWhiteScreen = function() {
    if (window.__wsStopRec) window.__wsStopRec();
    const ws = document.getElementById('white-screen-overlay');
    const finish = () => {
        if (ws) ws.classList.remove('active');
        document.body.classList.remove('ws-open');
        // The board was not redrawn while the White Screen was open; catch up once now
        if (window.__renderPendingWhileWhite) {
            window.__renderPendingWhileWhite = false;
            if (typeof render === 'function') render();
        }
    };
    clearTimeout(window.__wsRestTimer);
    if (document.body.classList.contains('ws-board-rest')) {
        // Let the board draw under the White Screen first, then lift the White Screen
        document.body.classList.remove('ws-board-rest');
        requestAnimationFrame(() => requestAnimationFrame(finish));
    } else finish();
};

document.addEventListener('keydown', (e) => {
    const ws = document.getElementById('white-screen-overlay');
    if (e.key === 'Escape' && ws && ws.classList.contains('active')) window.closeWhiteScreen();
});
