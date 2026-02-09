/**
 * MarineLisp - Local Secured Edition
 * 通信を一切行わず、ブラウザの IndexedDB とローカルフォルダ同期のみで動作します。
 */

let db, notes = [], currentNoteId = null;
let dirHandle = null;
let selectedTag = null;

const editor = document.getElementById('editor');
const preview = document.getElementById('preview');

// --- 1. データベース初期化 (IndexedDB) ---
const req = indexedDB.open("MarineLispLocalDB", 3);
req.onupgradeneeded = (e) => {
    const d = e.target.result;
    if(!d.objectStoreNames.contains("notes")) {
        d.createObjectStore("notes", { keyPath: "id" });
    }
};
req.onsuccess = (e) => {
    db = e.target.result;
    loadNotes();
};

function loadNotes() {
    db.transaction("notes").objectStore("notes").getAll().onsuccess = (e) => {
        notes = e.target.result.sort((a,b) => b.id - a.id);
        if (notes.length === 0) {
            createNewNote("StartProject", "(defun c:test () (princ \"\\nReady.\") (princ))");
        } else {
            currentNoteId = notes[0].id;
            showNote();
        }
    };
}

// --- 2. ローカルフォルダ同期機能 ---
async function syncFolder() {
    try {
        dirHandle = await window.showDirectoryPicker();
        document.getElementById('folder-label').innerText = "📍 " + dirHandle.name;
        updatePreview(); 
    } catch (err) { console.warn("Folder selection cancelled"); }
}

// --- 3. プレビュー更新 & セキュリティ処理 ---
let debounceTimer;
function onEditorInput() {
    checkBrackets();
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(updatePreview, 300);
}

async function updatePreview() {
    let content = editor.value;
    
    // 画像タグのローカルURL置換
    const imgRegex = /!\[img\]\((img-.+?\.(?:png|jpg|jpeg|gif|bmp))\)/gi;
    const matches = [...content.matchAll(imgRegex)];
    for (const match of matches) {
        const fileName = match[1];
        if (dirHandle) {
            try {
                const fileHandle = await dirHandle.getFileHandle(fileName);
                const file = await fileHandle.getFile();
                const imgUrl = URL.createObjectURL(file);
                content = content.replace(`(${fileName})`, `(${imgUrl})`);
            } catch (e) { /* Ignore file errors */ }
        }
    }

    // Markdownパース & サニタイズ (DOMPurify推奨)
    let rawHtml = marked.parse(content);
    preview.innerHTML = (typeof DOMPurify !== 'undefined') ? DOMPurify.sanitize(rawHtml) : rawHtml;

    // React Live 実行 (安全なFunctionコンストラクタを利用)
    renderReactLive();

    // シンタックスハイライト・数式
    if (window.renderMathInElement) renderMathInElement(preview, { delimiters: [{left: "$$", right: "$$", display: true}, {left: "$", right: "$", display: false}] });
    if (window.Prism) Prism.highlightAllUnder(preview);
    
    saveToDB();
}

function renderReactLive() {
    const reactBlocks = preview.querySelectorAll('code.language-react-live');
    reactBlocks.forEach((block, index) => {
        const containerId = `react-root-${index}`;
        const container = document.createElement('div');
        container.id = containerId;
        container.className = 'live-preview-container';
        block.parentElement.after(container);

        try {
            const transformedCode = Babel.transform(
                `(function() {
                    const React = window.React;
                    const ReactDOM = window.ReactDOM;
                    ${block.innerText}
                    const root = ReactDOM.createRoot(document.getElementById('${containerId}'));
                    if (typeof App !== 'undefined') { root.render(React.createElement(App)); }
                })()`, 
                { presets: ['react'] }
            ).code;
            new Function(transformedCode)();
        } catch (err) {
            container.innerHTML = `<pre style="color:red; font-size:10px;">Render Error: ${err.message}</pre>`;
        }
    });
}

// --- 4. ノート・タグ管理 ---
function saveToDB() {
    const n = notes.find(x => x.id === currentNoteId);
    if (!n) return;

    n.content = editor.value; 
    n.title = n.content.split('\n')[0].replace(/[#*`]/g,'').trim() || "Untitled";
    
    // タグ抽出 (#tag)
    const tagRegex = /#([^\s#]+)/g;
    n.tags = [...new Set([...n.content.matchAll(tagRegex)].map(m => m[1]))];

    db.transaction("notes", "readwrite").objectStore("notes").put(n); 
    renderList(); 
    renderTags();
}

function renderList() {
    const query = (document.getElementById('search-input')?.value || '').toLowerCase();
    const listEl = document.getElementById('note-list'); 
    if (!listEl) return;
    listEl.innerHTML = '';
    
    notes.filter(n => {
        const matchesQuery = n.title.toLowerCase().includes(query) || n.content.toLowerCase().includes(query);
        const matchesTag = !selectedTag || (n.tags && n.tags.includes(selectedTag));
        return matchesQuery && matchesTag;
    }).forEach(n => {
        const li = document.createElement('li');
        li.className = (n.id === currentNoteId ? 'active' : '');
        li.innerText = n.title;
        li.onclick = () => { currentNoteId = n.id; showNote(); };
        listEl.appendChild(li);
    });
}

function renderTags() {
    const tagListEl = document.getElementById('tag-list');
    if (!tagListEl) return;
    const allTags = new Set();
    notes.forEach(n => n.tags?.forEach(t => allTags.add(t)));

    tagListEl.innerHTML = `<span class="tag-badge ${!selectedTag ? 'active' : ''}" onclick="filterByTag(null)">すべて</span>`;
    allTags.forEach(tag => {
        const span = document.createElement('span');
        span.className = `tag-badge ${selectedTag === tag ? 'active' : ''}`;
        span.innerText = `#${tag}`;
        span.onclick = () => filterByTag(tag);
        tagListEl.appendChild(span);
    });
}

function filterByTag(tag) {
    selectedTag = tag;
    renderList();
    renderTags();
}

function showNote() {
    const n = notes.find(x => x.id === currentNoteId);
    if (n) { 
        editor.value = n.content; 
        updatePreview(); 
        checkBrackets(); 
    }
}

// --- 5. LISPファイル保存 (Shift-JIS変換対応) ---
async function saveLispToLocal() {
    if (!dirHandle) { alert("フォルダ同期が必要です"); return; }
    const n = notes.find(x => x.id === currentNoteId);
    const fileName = `${n.title.replace(/\.md$/i, '')}.lsp`;
    
    try {
        const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
        const writable = await fileHandle.createWritable();
        // Encoding.js が読み込まれている前提
        const sjisCodes = Encoding.convert(Encoding.stringToCode(editor.value), { to: 'SJIS', from: 'UNICODE' });
        await writable.write(new Uint8Array(sjisCodes));
        await writable.close();
        alert(`LISP保存完了: ${fileName}`);
    } catch (err) { alert("保存に失敗しました。書き込み権限を確認してください。"); }
}

function createNewNote(t="New", c="# ") {
    const n = { id: Date.now(), title: t, content: c, tags: [] };
    notes.unshift(n); currentNoteId = n.id;
    db.transaction("notes", "readwrite").objectStore("notes").put(n);
    showNote();
}

function checkBrackets() {
    const text = editor.value;
    const diff = (text.match(/\(/g) || []).length - (text.match(/\)/g) || []).length;
    const el = document.getElementById('bracket-counter');
    if (!el) return;
    el.innerText = diff === 0 ? "() OK" : `() ${diff > 0 ? 'Open:' + diff : 'Close:' + Math.abs(diff)}`;
    el.style.color = diff === 0 ? "#27ae60" : "#e74c3c";
}