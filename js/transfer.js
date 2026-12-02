/**
 * SimpleDataUploadToOffice (fork of PrivateBin) - user interface
 *
 * Three pages:
 *   upload   - pick files, they get encrypted for the owner (or a link is created)
 *   download - opened via a link, decrypts with the key in the URL fragment
 *   owner    - the owner's client: holds the private key, lists and decrypts uploads
 *
 * @license https://www.opensource.org/licenses/zlib-license.php The zlib/libpng License
 */

import * as core from './transfer-core.js';
import { ZipWriter, ZIP_LIMIT } from './transfer-zip.js';

const config = JSON.parse(document.getElementById('config').textContent);
const app = document.getElementById('app');
const lang = (navigator.language || 'de').toLowerCase().startsWith('de') ? 'de' : 'en';
const base = location.pathname;

const STRINGS = {
    de: {
        choose: 'Dateien auswählen',
        addMore: 'Weitere Dateien hinzufügen',
        dropHint: 'oder hierher ziehen',
        remove: 'Entfernen',
        modeInbox: 'Senden',
        modeLink: 'Link erstellen',
        inboxInfo: 'Die Dateien werden auf Ihrem Gerät verschlüsselt. Öffnen kann sie nur der Empfänger.',
        linkInfo: 'Sie erhalten einen Link. Wer den Link hat, kann die Dateien herunterladen.',
        linkWarn: 'Wer den Link hat, kann die Dateien herunterladen.',
        addNote: 'Nachricht hinzufügen',
        typeRejected: 'Nicht erlaubt: {0}. Erlaubt sind: {1}.',
        typeWarning: '„{0}“ ist kein erlaubter Dateityp. Die Datei könnte gefährlich sein. Trotzdem speichern?',
        type_image: 'Bilder',
        type_pdf: 'PDF',
        type_docx: 'Word (.docx)',
        type_xlsx: 'Excel (.xlsx)',
        type_pptx: 'PowerPoint (.pptx)',
        type_doc: 'alte Office-Dateien (.doc/.xls)',
        type_eml: 'E-Mails (.eml)',
        name: 'Ihr Name',
        email: 'Ihre E-Mail-Adresse',
        optional: '(optional)',
        senderMissing: 'Bitte Name und E-Mail-Adresse angeben.',
        emailInvalid: 'Bitte eine gültige E-Mail-Adresse angeben.',
        viaEmail: 'per E-Mail',
        notePlaceholder: 'Ihre Nachricht (optional)',
        validFor: 'Link gültig für',
        sendOne: 'Datei senden ({0})',
        sendMany: '{1} Dateien senden ({0})',
        createLink: 'Link erstellen ({0})',
        tooMany: 'Höchstens {0} Dateien auf einmal.',
        tooLarge: 'Zusammen höchstens {0}.',
        noFolders: 'Ordner können nicht direkt gesendet werden. Bitte die Dateien darin auswählen oder den Ordner als ZIP packen.',
        working: 'Wird verschlüsselt und übertragen …',
        keepOpen: 'Bitte diese Seite geöffnet lassen.',
        cancel: 'Abbrechen',
        doneInbox: 'Fertig! Ihre Dateien sind sicher angekommen.',
        doneLink: 'Fertig! Ihr Link:',
        copy: 'Kopieren',
        copied: 'Kopiert ✓',
        share: 'Teilen',
        validUntil: 'Gültig bis {0}.',
        sendMore: 'Weitere Dateien senden',
        notSetUp: 'Hier ist noch kein Empfänger eingerichtet.',
        errNetwork: 'Keine Verbindung zum Server. Bitte Internetverbindung prüfen und erneut versuchen.',
        errDecrypt: 'Die Daten konnten nicht entschlüsselt werden. Ist der Link vollständig?',
        errNotFound: 'Diese Dateien gibt es nicht (mehr). Der Link ist abgelaufen oder wurde gelöscht.',
        errIncomplete: 'Der Link ist unvollständig. Bitte den kompletten Link verwenden, inklusive des Teils nach dem #.',
        errGeneric: 'Das hat leider nicht geklappt: {0}',
        errPassword: 'Falsches Passwort.',
        errKeyfile: 'Das ist keine gültige Schlüsseldatei.',
        errBrowser: 'Dieser Browser ist zu alt. Bitte einen aktuellen Browser verwenden.',
        loading: 'Wird geladen …',
        receivedOne: 'Sie haben 1 Datei erhalten',
        receivedMany: 'Sie haben {0} Dateien erhalten',
        download: 'Herunterladen',
        downloadAll: 'Alle herunterladen',
        availableUntil: 'Verfügbar bis {0}.',
        e2e: 'Ende-zu-Ende-verschlüsselt. Der Server kennt weder Inhalte noch Dateinamen.',
        ownerTitle: 'Empfang',
        setupIntro: 'Nur für den Empfänger. Hier öffnen Sie die empfangenen Dateien. Ihr privater Schlüssel verlässt dieses Gerät nie.',
        openKey: 'Schlüsseldatei öffnen',
        newKey: 'Neuen Schlüssel erstellen',
        password: 'Passwort',
        passwordRepeat: 'Passwort wiederholen',
        passwordHint: 'Schützt die Schlüsseldatei. Leer lassen für keinen Schutz (nicht empfohlen).',
        passwordMismatch: 'Die Passwörter stimmen nicht überein.',
        unlock: 'Entsperren',
        create: 'Schlüssel erstellen',
        back: 'Zurück',
        keyCreated: 'Die Schlüsseldatei wurde heruntergeladen. Bewahren Sie sie sicher auf – ohne sie lassen sich empfangene Dateien nicht mehr öffnen.',
        configHint: 'Diese Zeilen in cfg/conf.php auf dem Server eintragen:',
        continue: 'Weiter',
        replaceWarn: 'Achtung: Auf dem Server ist bereits ein anderer Schlüssel eingetragen. Wird er ersetzt, lassen sich bisherige Übertragungen nur noch mit der alten Schlüsseldatei öffnen.',
        keyMismatch: 'Der Schlüssel auf diesem Gerät passt nicht zur Server-Konfiguration. Neue Uploads lassen sich damit nicht öffnen. Richtige Konfiguration für diesen Schlüssel:',
        tabInbox: 'Eingang',
        tabLink: 'Link erstellen',
        refresh: 'Aktualisieren',
        inboxEmpty: 'Noch nichts empfangen.',
        badgeNew: 'Neu',
        badgeLink: 'Link',
        copyLink: 'Link kopieren',
        delete: 'Löschen',
        confirmDelete: 'Wirklich löschen? Das kann nicht rückgängig gemacht werden.',
        foreignLink: 'Von einem Besucher erstellter Link. Der Inhalt ist nur mit dem Link lesbar.',
        filesOne: '1 Datei',
        filesMany: '{0} Dateien',
        forget: 'Schlüssel von diesem Gerät entfernen',
        confirmForget: 'Schlüssel von diesem Gerät entfernen? Danach brauchen Sie wieder die Schlüsseldatei.',
        noStorage: 'Dieser Browser kann den Schlüssel nicht speichern. Sie müssen die Schlüsseldatei bei jedem Besuch neu öffnen.',
        units: ['Minute', 'Minuten', 'Stunde', 'Stunden', 'Tag', 'Tage', 'Woche', 'Wochen', 'Monat', 'Monate', 'Jahr', 'Jahre']
    },
    en: {
        choose: 'Choose files',
        addMore: 'Add more files',
        dropHint: 'or drop them here',
        remove: 'Remove',
        modeInbox: 'Send',
        modeLink: 'Create link',
        inboxInfo: 'Files are encrypted on your device. Only the recipient can open them.',
        linkInfo: 'You get a link. Anyone with the link can download the files.',
        linkWarn: 'Anyone with the link can download the files.',
        addNote: 'Add a message',
        typeRejected: 'Not allowed: {0}. Allowed are: {1}.',
        typeWarning: '"{0}" is not an allowed file type. It could be dangerous. Save anyway?',
        type_image: 'images',
        type_pdf: 'PDF',
        type_docx: 'Word (.docx)',
        type_xlsx: 'Excel (.xlsx)',
        type_pptx: 'PowerPoint (.pptx)',
        type_doc: 'legacy Office files (.doc/.xls)',
        type_eml: 'e-mails (.eml)',
        name: 'Your name',
        email: 'Your e-mail address',
        optional: '(optional)',
        senderMissing: 'Please enter your name and e-mail address.',
        emailInvalid: 'Please enter a valid e-mail address.',
        viaEmail: 'via e-mail',
        notePlaceholder: 'Your message (optional)',
        validFor: 'Link valid for',
        sendOne: 'Send file ({0})',
        sendMany: 'Send {1} files ({0})',
        createLink: 'Create link ({0})',
        tooMany: 'At most {0} files at once.',
        tooLarge: 'At most {0} in total.',
        noFolders: 'Folders can\'t be sent directly. Please select the files inside or zip the folder.',
        working: 'Encrypting and uploading …',
        keepOpen: 'Please keep this page open.',
        cancel: 'Cancel',
        doneInbox: 'Done! Your files arrived safely.',
        doneLink: 'Done! Your link:',
        copy: 'Copy',
        copied: 'Copied ✓',
        share: 'Share',
        validUntil: 'Valid until {0}.',
        sendMore: 'Send more files',
        notSetUp: 'No recipient has been set up here yet.',
        errNetwork: 'Can\'t reach the server. Please check your connection and try again.',
        errDecrypt: 'The data could not be decrypted. Is the link complete?',
        errNotFound: 'These files don\'t exist (anymore). The link expired or was deleted.',
        errIncomplete: 'The link is incomplete. Please use the whole link, including the part after the #.',
        errGeneric: 'That didn\'t work: {0}',
        errPassword: 'Wrong password.',
        errKeyfile: 'This is not a valid key file.',
        errBrowser: 'This browser is too old. Please use a current browser.',
        loading: 'Loading …',
        receivedOne: 'You received 1 file',
        receivedMany: 'You received {0} files',
        download: 'Download',
        downloadAll: 'Download all',
        availableUntil: 'Available until {0}.',
        e2e: 'End-to-end encrypted. The server knows neither contents nor file names.',
        ownerTitle: 'Inbox',
        setupIntro: 'For the recipient only. Open received files here. Your private key never leaves this device.',
        openKey: 'Open key file',
        newKey: 'Create new key',
        password: 'Password',
        passwordRepeat: 'Repeat password',
        passwordHint: 'Protects the key file. Leave empty for no protection (not recommended).',
        passwordMismatch: 'The passwords don\'t match.',
        unlock: 'Unlock',
        create: 'Create key',
        back: 'Back',
        keyCreated: 'The key file was downloaded. Keep it safe – without it, received files can\'t be opened anymore.',
        configHint: 'Add these lines to cfg/conf.php on the server:',
        continue: 'Continue',
        replaceWarn: 'Warning: the server already has a different key. If you replace it, earlier transfers can only be opened with the old key file.',
        keyMismatch: 'The key on this device doesn\'t match the server configuration. New uploads can\'t be opened with it. Correct configuration for this key:',
        tabInbox: 'Inbox',
        tabLink: 'Create link',
        refresh: 'Refresh',
        inboxEmpty: 'Nothing received yet.',
        badgeNew: 'New',
        badgeLink: 'Link',
        copyLink: 'Copy link',
        delete: 'Delete',
        confirmDelete: 'Really delete? This can\'t be undone.',
        foreignLink: 'Link created by a visitor. The content can only be read with the link.',
        filesOne: '1 file',
        filesMany: '{0} files',
        forget: 'Remove key from this device',
        confirmForget: 'Remove the key from this device? You will need the key file again.',
        noStorage: 'This browser can\'t store the key. You need to open the key file on every visit.',
        units: ['minute', 'minutes', 'hour', 'hours', 'day', 'days', 'week', 'weeks', 'month', 'months', 'year', 'years']
    }
};

// file picker hints for the allowed types, the real check is done on the content
const ACCEPT = {
    image: 'image/*,.heic,.heif',
    pdf: '.pdf,application/pdf',
    docx: '.docx',
    xlsx: '.xlsx',
    pptx: '.pptx',
    doc: '.doc,.xls,.ppt',
    eml: '.eml,message/rfc822'
};

function t (key, ...args) {
    let text = STRINGS[lang][key] ?? STRINGS.de[key] ?? key;
    args.forEach((arg, i) => {
        text = text.replace('{' + i + '}', arg);
    });
    return text;
}

function h (tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (value === false || value === null || value === undefined) {
            continue;
        }
        if (key === 'class') {
            el.className = value;
        } else if (key.startsWith('on')) {
            el.addEventListener(key.slice(2), value);
        } else if (key === 'value') {
            el.value = value;
        } else {
            el.setAttribute(key, value === true ? '' : value);
        }
    }
    for (const child of children.flat()) {
        if (child !== null && child !== undefined && child !== false) {
            el.append(child instanceof Node ? child : String(child));
        }
    }
    return el;
}

function render (...nodes) {
    app.replaceChildren(h('h1', {}, config.name), ...nodes);
}

function formatSize (bytes) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (bytes >= 1000 && i < units.length - 1) {
        bytes /= 1000;
        ++i;
    }
    return new Intl.NumberFormat(lang, { maximumFractionDigits: i ? 1 : 0 }).format(bytes) + ' ' + units[i];
}

function formatDate (timestamp) {
    return new Date(timestamp).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
}

function formatDuration (seconds) {
    const steps = [[31536000, 10], [2592000, 8], [604800, 6], [86400, 4], [3600, 2], [60, 0]];
    for (const [unit, index] of steps) {
        if (seconds >= unit && seconds % unit === 0) {
            const n = seconds / unit;
            return n + ' ' + STRINGS[lang].units[index + (n === 1 ? 0 : 1)];
        }
    }
    return seconds + ' s';
}

function filesLabel (count) {
    return count === 1 ? t('filesOne') : t('filesMany', count);
}

function errorText (error) {
    if (error.status === 404) {
        return t('errNotFound');
    }
    switch (error.message) {
        case 'network': return t('errNetwork');
        case 'decrypt': return t('errDecrypt');
        case 'password': return t('errPassword');
        case 'keyfile': return t('errKeyfile');
    }
    return t('errGeneric', error.message);
}

function errorBox (error) {
    return h('p', { class: 'error', role: 'alert' }, typeof error === 'string' ? error : errorText(error));
}

function saveBlob (blob, name) {
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name, class: 'hidden' });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function copyText (text, button) {
    try {
        await navigator.clipboard.writeText(text);
    } catch (e) {
        const field = button.parentElement.querySelector('input, textarea');
        if (field) {
            field.select();
            document.execCommand('copy');
        }
    }
    const label = button.textContent;
    button.textContent = t('copied');
    setTimeout(() => {
        button.textContent = label;
    }, 2000);
}

function linkUrl (id, key) {
    return location.origin + base + '?' + id + '#' + key;
}

function copyField (value, multiline = false) {
    const field = multiline
        ? h('textarea', { readonly: true, wrap: 'off', rows: value.split('\n').length + 1, class: 'mono', onfocus: e => e.target.select() }, value)
        : h('input', { readonly: true, value, class: 'mono', onfocus: e => e.target.select() });
    const actions = [h('button', { type: 'button', onclick: e => copyText(value, e.currentTarget) }, t('copy'))];
    if (!multiline && navigator.share) {
        actions.push(h('button', { type: 'button', onclick: () => navigator.share({ url: value }).catch(() => {}) }, t('share')));
    }
    return h('div', { class: 'copy' }, field, h('div', { class: 'row' }, actions));
}

/**
 * download and decrypt a single file, streamed to disk where supported
 */
async function saveFile (api, record, key, manifest, index, onBytes) {
    const file = manifest.files[index];
    let writable = null;
    if (file.size > 256 * 1024 * 1024 && window.showSaveFilePicker) {
        try {
            const handle = await window.showSaveFilePicker({ suggestedName: file.name });
            writable = await handle.createWritable();
        } catch (e) {
            if (e.name === 'AbortError') {
                return;
            }
        }
    }
    if (writable) {
        // streamed to disk, only the uploader's type check applies
        for await (const chunk of core.decryptFile(api, record, key, index)) {
            await writable.write(chunk);
            onBytes(chunk.length);
        }
        await writable.close();
        return;
    }
    const parts = await checkedParts(api, record, key, manifest, index, onBytes);
    if (parts) {
        saveBlob(new Blob(parts, { type: file.type || 'application/octet-stream' }), file.name);
    }
}

/**
 * decrypt a file into memory and check its content against the allowed types
 *
 * The uploader's browser already checks this, but a manipulated client could
 * skip that, so the decrypted content is checked again. Returns null if the
 * user decides not to save a file of an unexpected type.
 */
async function checkedParts (api, record, key, manifest, index, onBytes) {
    const parts = [];
    for await (const chunk of core.decryptFile(api, record, key, index)) {
        parts.push(chunk);
        onBytes(chunk.length);
    }
    if (config.allowedTypes.length && !config.allowedTypes.includes(await core.detectType(new Blob(parts)))) {
        if (!confirm(t('typeWarning', manifest.files[index].name))) {
            return null;
        }
    }
    return parts;
}

async function saveAll (api, record, key, manifest, onBytes) {
    const total = manifest.files.reduce((sum, file) => sum + file.size, 0);
    if (manifest.files.length === 1 || total > ZIP_LIMIT) {
        for (let i = 0; i < manifest.files.length; ++i) {
            await saveFile(api, record, key, manifest, i, onBytes);
        }
        return;
    }
    const zip = new ZipWriter();
    for (let i = 0; i < manifest.files.length; ++i) {
        const file = manifest.files[i];
        const parts = await checkedParts(api, record, key, manifest, i, onBytes);
        if (parts) {
            await zip.add(file.name, file.modified, parts);
        }
    }
    const stamp = new Date(manifest.created || Date.now()).toISOString().slice(0, 10);
    saveBlob(zip.blob(), (config.name + ' ' + stamp).replace(/[\\/:*?"<>|]/g, '_') + '.zip');
}

/**
 * runs a download action on a button, showing the progress in it
 */
function downloadButton (label, total, action, className = '') {
    const button = h('button', { type: 'button', class: className }, label);
    button.addEventListener('click', async () => {
        if (button.disabled) {
            return;
        }
        button.disabled = true;
        let done = 0;
        const error = button.parentElement.querySelector('.error');
        if (error) {
            error.remove();
        }
        try {
            await action(bytes => {
                done += bytes;
                button.textContent = Math.floor(100 * done / Math.max(1, total)) + ' %';
            });
            button.textContent = label + ' ✓';
        } catch (e) {
            button.textContent = label;
            button.after(errorBox(e));
        } finally {
            button.disabled = false;
        }
    });
    return button;
}

function fileList (manifest, record, key, api) {
    return h('ul', { class: 'files' }, manifest.files.map((file, i) => h('li', {},
        h('span', { class: 'name', title: file.name }, file.name),
        h('span', { class: 'size' }, formatSize(file.size)),
        downloadButton('⤓', file.size, onBytes => saveFile(api, record, key, manifest, i, onBytes), 'icon')
    )));
}

/**
 * file picker with upload, used on the upload page and in the owner client
 *
 * options: modes (['inbox', 'link']), api, wrapForOwner
 */
function uploadWidget (options) {
    const box = h('section', { class: 'widget' });
    const state = { files: [], note: '', name: '', email: '', mode: options.modes[0], error: '', expire: null };
    // sender details are asked for on uploads to the owner, not when the owner creates links
    const askSender = () => state.mode === 'inbox' && config.sender !== 'off';
    const expireKeys = Object.keys(config.expire);
    state.expire = expireKeys.includes(config.expireDefault) ? config.expireDefault : expireKeys[0];
    let selecting = true;

    // the owner may send any file type, everybody else only the allowed ones
    const allowed = options.wrapForOwner ? [] : config.allowedTypes;

    const addFiles = async (list, error = '') => {
        const incoming = Array.from(list);
        const rejected = await core.rejectedFiles(incoming, allowed);
        for (const file of incoming) {
            if (!rejected.includes(file) &&
                !state.files.some(f => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified)) {
                state.files.push(file);
            }
        }
        state.error = rejected.length
            ? t('typeRejected', rejected.map(file => file.name).join(', '), allowed.map(type => t('type_' + type)).join(', '))
            : error;
        selectView();
    };

    box.addEventListener('dragover', e => {
        if (selecting) {
            e.preventDefault();
            box.classList.add('dragging');
        }
    });
    box.addEventListener('dragleave', () => box.classList.remove('dragging'));
    box.addEventListener('drop', e => {
        box.classList.remove('dragging');
        if (!selecting) {
            return;
        }
        e.preventDefault();
        const items = Array.from(e.dataTransfer.items || []);
        const folders = items.some(item => item.webkitGetAsEntry && item.webkitGetAsEntry()?.isDirectory);
        addFiles(Array.from(e.dataTransfer.files).filter((file, i) => {
            const entry = items[i] && items[i].webkitGetAsEntry ? items[i].webkitGetAsEntry() : null;
            return !entry || entry.isFile;
        }), folders ? t('noFolders') : '');
    });

    function selectView () {
        selecting = true;
        const total = state.files.reduce((sum, file) => sum + file.size, 0);
        let problem = state.error;
        if (state.files.length > config.maxFiles) {
            problem = t('tooMany', config.maxFiles);
        } else if (total > config.maxSize) {
            problem = t('tooLarge', formatSize(config.maxSize));
        }

        const input = h('input', {
            type: 'file',
            multiple: true,
            accept: allowed.map(type => ACCEPT[type]).join(',') || null,
            class: 'hidden',
            onchange: () => addFiles(input.files)
        });
        const nodes = [];
        if (options.modes.length > 1) {
            nodes.push(h('div', { class: 'switch', role: 'tablist' }, options.modes.map(mode => h('button', {
                type: 'button',
                role: 'tab',
                'aria-selected': String(state.mode === mode),
                class: state.mode === mode ? 'active' : '',
                onclick: () => {
                    state.mode = mode;
                    selectView();
                }
            }, mode === 'inbox' ? t('modeInbox') : t('modeLink')))));
        }
        nodes.push(h('p', { class: 'info' }, state.mode === 'inbox' ? t('inboxInfo') : t('linkInfo')));
        nodes.push(input, h('button', { type: 'button', class: 'drop', onclick: () => input.click() },
            h('span', { class: 'plus', 'aria-hidden': 'true' }, '+'),
            h('strong', {}, state.files.length ? t('addMore') : t('choose')),
            h('small', {}, t('dropHint'))
        ));
        if (state.files.length) {
            nodes.push(h('ul', { class: 'files' }, state.files.map((file, i) => h('li', {},
                h('span', { class: 'name', title: file.name }, file.name),
                h('span', { class: 'size' }, formatSize(file.size)),
                h('button', {
                    type: 'button',
                    class: 'icon',
                    title: t('remove'),
                    'aria-label': t('remove') + ': ' + file.name,
                    onclick: () => {
                        state.files.splice(i, 1);
                        state.error = '';
                        selectView();
                    }
                }, '×')
            ))));
            const note = h('textarea', {
                rows: 3,
                maxlength: 5000,
                placeholder: t('notePlaceholder'),
                oninput: e => {
                    state.note = e.target.value;
                }
            }, state.note);
            if (askSender()) {
                const required = config.sender === 'required';
                const field = (key, type, autocomplete) => h('label', { class: 'field' },
                    h('span', {}, t(key) + (required ? ' *' : ' ' + t('optional'))),
                    h('input', {
                        type,
                        name: key,
                        autocomplete,
                        required,
                        maxlength: 200,
                        value: state[key],
                        oninput: e => {
                            state[key] = e.target.value;
                        }
                    })
                );
                nodes.push(field('name', 'text', 'name'), field('email', 'email', 'email'));
            }
            nodes.push(h('details', { open: Boolean(state.note) }, h('summary', {}, t('addNote')), note));
            if (state.mode === 'link') {
                nodes.push(h('label', { class: 'expire' }, t('validFor') + ' ',
                    h('select', { onchange: e => { state.expire = e.target.value; } }, expireKeys.map(key =>
                        h('option', { value: key, selected: key === state.expire }, formatDuration(config.expire[key]))
                    ))
                ));
            }
        }
        if (problem) {
            nodes.push(errorBox(problem));
        }
        if (state.files.length) {
            const label = state.mode === 'link'
                ? t('createLink', formatSize(total))
                : t(state.files.length === 1 ? 'sendOne' : 'sendMany', formatSize(total), state.files.length);
            nodes.push(h('button', { type: 'button', class: 'primary', disabled: Boolean(problem) && problem !== state.error, onclick: send }, label));
        }
        box.replaceChildren(...nodes);
    }

    function senderProblem () {
        if (!askSender()) {
            return '';
        }
        const name = state.name.trim();
        const email = state.email.trim();
        if (config.sender === 'required' && (!name || !email)) {
            return t('senderMissing');
        }
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return t('emailInvalid');
        }
        return '';
    }

    async function send () {
        const invalid = senderProblem();
        if (invalid) {
            state.error = invalid;
            selectView();
            const field = box.querySelector(state.name.trim() ? 'input[name=email]' : 'input[name=name]');
            if (field) {
                field.focus();
            }
            return;
        }
        selecting = false;
        state.error = '';
        const controller = new AbortController();
        const bar = h('progress', { max: 1000, value: 0 });
        const percent = h('strong', {}, '0 %');
        box.replaceChildren(h('div', { class: 'working' },
            h('p', {}, t('working')),
            bar,
            percent,
            h('p', { class: 'info' }, t('keepOpen')),
            h('button', { type: 'button', onclick: () => controller.abort() }, t('cancel'))
        ));
        const guard = e => {
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', guard);
        try {
            const result = await core.upload(options.api, state.files, {
                mode: state.mode,
                ownerKey: config.ownerKey,
                keyId: config.keyId,
                wrapForOwner: options.wrapForOwner,
                note: state.note.trim(),
                sender: askSender() ? { name: state.name.trim(), email: state.email.trim() } : null,
                expire: state.expire,
                signal: controller.signal,
                onProgress: (done, total) => {
                    const value = total ? done / total : 1;
                    bar.value = Math.round(value * 1000);
                    percent.textContent = Math.floor(value * 100) + ' %';
                }
            });
            doneView(result);
            if (options.onSent) {
                options.onSent(result);
            }
        } catch (e) {
            if (e.name !== 'AbortError') {
                state.error = errorText(e);
            }
            selectView();
        } finally {
            window.removeEventListener('beforeunload', guard);
        }
    }

    function doneView (result) {
        const nodes = [h('div', { class: 'check', 'aria-hidden': 'true' }, '✓')];
        if (state.mode === 'link') {
            nodes.push(h('p', { class: 'lead' }, t('doneLink')), copyField(linkUrl(result.id, result.linkKey)));
            const seconds = config.expire[state.expire];
            nodes.push(h('p', { class: 'info' }, t('validUntil', formatDate(Date.now() + seconds * 1000)) + ' ' + t('linkWarn')));
        } else {
            nodes.push(h('p', { class: 'lead' }, t('doneInbox')));
        }
        nodes.push(h('button', {
            type: 'button',
            class: 'primary',
            onclick: () => {
                state.files = [];
                state.note = '';
                selectView();
            }
        }, t('sendMore')));
        box.replaceChildren(h('div', { class: 'done' }, nodes));
    }

    selectView();
    return box;
}

/* ---------- upload page ---------- */

function uploadPage () {
    const modes = [];
    if (config.ownerKey) {
        modes.push('inbox');
    }
    if (config.publicLinks) {
        modes.push('link');
    }
    if (!modes.length) {
        render(h('p', { class: 'info' }, t('notSetUp')));
        return;
    }
    render(uploadWidget({ modes, api: new core.Api(base) }));
}

/* ---------- download page ---------- */

async function downloadPage () {
    const id = location.search.slice(1).split('&')[0];
    const linkKey = location.hash.slice(1);
    if (!linkKey) {
        render(errorBox(t('errIncomplete')));
        return;
    }
    render(h('p', { class: 'info' }, t('loading')));
    const api = new core.Api(base);
    try {
        const record = await api.request('get', { params: { id } });
        const key = await core.transferKey(record, { linkKey });
        const manifest = await core.openManifest(record, key);
        const total = manifest.files.reduce((sum, file) => sum + file.size, 0);
        const count = manifest.files.length;
        render(h('section', { class: 'widget' },
            h('p', { class: 'lead' }, count === 1 ? t('receivedOne') : t('receivedMany', count)),
            manifest.note ? h('blockquote', {}, manifest.note) : null,
            fileList(manifest, record, key, api),
            downloadButton(count === 1 ? t('download') : t('downloadAll') + ' (' + formatSize(total) + ')', total,
                onBytes => saveAll(api, record, key, manifest, onBytes), 'primary'),
            record.meta.expire_date ? h('p', { class: 'info' }, t('availableUntil', formatDate(record.meta.expire_date * 1000))) : null,
            h('p', { class: 'info small' }, '🔒 ' + t('e2e'))
        ));
    } catch (e) {
        render(errorBox(e));
    }
}

/* ---------- owner client ---------- */

const keyStore = {
    open () {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open('simple-data-upload', 1);
            request.onupgradeneeded = () => request.result.createObjectStore('keys');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    },
    async run (mode, fn) {
        const db = await this.open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('keys', mode);
            const request = fn(tx.objectStore('keys'));
            tx.oncomplete = () => resolve(request.result);
            tx.onerror = () => reject(tx.error);
        });
    },
    get () {
        return this.run('readonly', store => store.get('owner'));
    },
    set (owner) {
        return this.run('readwrite', store => store.put(owner, 'owner'));
    },
    clear () {
        return this.run('readwrite', store => store.delete('owner'));
    }
};

const seen = {
    ids: (() => {
        try {
            return new Set(JSON.parse(localStorage.getItem('seen') || '[]'));
        } catch (e) {
            return new Set();
        }
    })(),
    has (id) {
        return this.ids.has(id);
    },
    add (id) {
        this.ids.add(id);
        try {
            localStorage.setItem('seen', JSON.stringify(Array.from(this.ids).slice(-1000)));
        } catch (e) {
            // not persisted, that's fine
        }
    }
};

async function ownerPage () {
    document.title = config.name + ' – ' + t('ownerTitle');
    let owner = null;
    try {
        owner = await keyStore.get();
    } catch (e) {
        owner = null;
    }
    if (owner && owner.privateKey) {
        ownerMain(owner, true);
    } else {
        ownerSetup();
    }
}

async function remember (owner) {
    try {
        await keyStore.set(owner);
        return true;
    } catch (e) {
        return false;
    }
}

function configSnippet (publicKey, tokenHash) {
    return '[transfer]\nowner_public_key = "' + publicKey + '"\nowner_token_hash = "' + tokenHash + '"';
}

function ownerSetup (error = null) {
    const input = h('input', { type: 'file', accept: '.json,application/json', class: 'hidden' });
    input.addEventListener('change', async () => {
        const file = input.files[0];
        if (!file) {
            return;
        }
        let content;
        try {
            content = JSON.parse(await file.text());
        } catch (e) {
            ownerSetup(new core.TransferError('keyfile'));
            return;
        }
        if (core.keyFileNeedsPassword(content)) {
            ownerUnlock(content);
        } else {
            try {
                const owner = await core.loadOwner(content);
                ownerMain(owner, await remember(owner));
            } catch (e) {
                ownerSetup(e);
            }
        }
    });
    render(h('section', { class: 'widget' },
        h('h2', {}, t('ownerTitle')),
        h('p', { class: 'info' }, t('setupIntro')),
        error ? errorBox(error) : null,
        input,
        h('button', { type: 'button', class: 'primary', onclick: () => input.click() }, t('openKey')),
        h('button', { type: 'button', onclick: () => ownerCreate() }, t('newKey'))
    ));
}

function ownerUnlock (content, error = null) {
    const password = h('input', { type: 'password', autocomplete: 'current-password', placeholder: t('password') });
    const form = h('form', { class: 'widget' },
        h('h2', {}, t('ownerTitle')),
        error ? errorBox(error) : null,
        password,
        h('button', { type: 'submit', class: 'primary' }, t('unlock')),
        h('button', { type: 'button', onclick: () => ownerSetup() }, t('back'))
    );
    form.addEventListener('submit', async e => {
        e.preventDefault();
        form.querySelector('.primary').disabled = true;
        try {
            const owner = await core.loadOwner(content, password.value);
            ownerMain(owner, await remember(owner));
        } catch (err) {
            ownerUnlock(content, err);
        }
    });
    render(form);
    password.focus();
}

function ownerCreate (error = null) {
    const password = h('input', { type: 'password', autocomplete: 'new-password', placeholder: t('password') });
    const repeat = h('input', { type: 'password', autocomplete: 'new-password', placeholder: t('passwordRepeat') });
    const form = h('form', { class: 'widget' },
        h('h2', {}, t('newKey')),
        config.ownerKey ? h('p', { class: 'warning' }, t('replaceWarn')) : null,
        error ? errorBox(error) : null,
        password,
        repeat,
        h('p', { class: 'info small' }, t('passwordHint')),
        h('button', { type: 'submit', class: 'primary' }, t('create')),
        h('button', { type: 'button', onclick: () => ownerSetup() }, t('back'))
    );
    form.addEventListener('submit', async e => {
        e.preventDefault();
        if (password.value !== repeat.value) {
            ownerCreate(t('passwordMismatch'));
            return;
        }
        form.querySelector('.primary').disabled = true;
        const { file, config: lines } = await core.generateOwner(password.value);
        saveBlob(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }),
            config.name.replace(/[\\/:*?"<>|]/g, '_') + ' Schluessel ' + file.kid + '.json');
        const owner = await core.loadOwner(file, password.value);
        render(h('section', { class: 'widget' },
            h('div', { class: 'check', 'aria-hidden': 'true' }, '✓'),
            h('p', {}, t('keyCreated')),
            h('p', { class: 'info' }, t('configHint')),
            copyField(configSnippet(lines.owner_public_key, lines.owner_token_hash), true),
            h('button', {
                type: 'button',
                class: 'primary',
                onclick: async () => ownerMain(owner, await remember(owner))
            }, t('continue'))
        ));
    });
    render(form);
    password.focus();
}

async function ownerMain (owner, stored) {
    const api = new core.Api(base, owner.token);
    const content = h('div', {});
    const tabs = ['inbox', 'link'].map(tab => h('button', {
        type: 'button',
        role: 'tab',
        onclick: () => show(tab)
    }, tab === 'inbox' ? t('tabInbox') : t('tabLink')));

    const header = [];
    if (owner.publicKey !== config.ownerKey) {
        const tokenHash = await core.sha256Hex(new TextEncoder().encode(owner.token));
        header.push(h('div', { class: 'warning' },
            h('p', {}, t('keyMismatch')),
            copyField(configSnippet(owner.publicKey, tokenHash), true)
        ));
    }
    if (!stored) {
        header.push(h('p', { class: 'warning' }, t('noStorage')));
    }

    function show (tab) {
        tabs.forEach((button, i) => {
            const active = (i === 0) === (tab === 'inbox');
            button.className = active ? 'active' : '';
            button.setAttribute('aria-selected', String(active));
        });
        if (tab === 'inbox') {
            inbox(owner, api, content);
        } else {
            content.replaceChildren(uploadWidget({ modes: ['link'], api, wrapForOwner: true }));
        }
    }

    render(
        ...header,
        h('div', { class: 'switch', role: 'tablist' }, tabs),
        content,
        h('footer', {}, h('button', {
            type: 'button',
            class: 'link',
            onclick: async () => {
                if (confirm(t('confirmForget'))) {
                    try {
                        await keyStore.clear();
                    } catch (e) {
                        // nothing stored
                    }
                    ownerSetup();
                }
            }
        }, t('forget')))
    );
    show('inbox');
}

async function inbox (owner, api, container) {
    container.replaceChildren(h('p', { class: 'info' }, t('loading')));
    let transfers;
    try {
        transfers = (await api.request('list')).transfers;
    } catch (e) {
        container.replaceChildren(errorBox(e));
        return;
    }
    const refresh = h('button', { type: 'button', class: 'link', onclick: () => inbox(owner, api, container) }, '↻ ' + t('refresh'));
    if (!transfers.length) {
        container.replaceChildren(h('p', { class: 'info' }, t('inboxEmpty')), refresh);
        return;
    }
    const cards = await Promise.all(transfers.map(record => transferCard(owner, api, record, container)));
    container.replaceChildren(refresh, ...cards);
}

function senderLine (sender) {
    if (!sender || (!sender.name && !sender.email)) {
        return null;
    }
    const email = /^[^\s@<>"]+@[^\s@<>"]+$/.test(sender.email || '') ? sender.email : '';
    return h('p', { class: 'sender' },
        h('strong', {}, sender.name || sender.email),
        email && sender.name ? ' · ' : null,
        email && sender.name ? h('a', { href: 'mailto:' + encodeURIComponent(email).replace('%40', '@') }, email) : null
    );
}

async function transferCard (owner, api, record, container) {
    const card = h('article', { class: 'card' });
    const meta = [formatDate(record.meta.created * 1000)];
    const badges = [];
    if (!seen.has(record.id)) {
        badges.push(h('span', { class: 'badge new' }, t('badgeNew')));
    }
    if (record.mode === 'link') {
        badges.push(h('span', { class: 'badge' }, t('badgeLink')));
    }
    const remove = h('button', {
        type: 'button',
        class: 'danger',
        onclick: async () => {
            if (!confirm(t('confirmDelete'))) {
                return;
            }
            try {
                await api.request('delete', { params: { id: record.id }, json: {} });
                card.remove();
            } catch (e) {
                remove.after(errorBox(e));
            }
        }
    }, t('delete'));

    if (record.mode === 'link' && !record.owner) {
        const total = record.sizes.reduce((sum, size) => sum + size, 0);
        card.append(
            h('header', {}, badges, h('span', {}, meta.join(' · ') + ' · ' + filesLabel(record.sizes.length) + ' · ~' + formatSize(total))),
            h('p', { class: 'info small' }, t('foreignLink')),
            h('div', { class: 'row' }, remove)
        );
        return card;
    }

    try {
        const key = await core.transferKey(record, { owner });
        const manifest = await core.openManifest(record, key);
        const total = manifest.files.reduce((sum, file) => sum + file.size, 0);
        meta.push(filesLabel(manifest.files.length), formatSize(total));
        if (record.meta.expire_date) {
            meta.push('⌛ ' + formatDate(record.meta.expire_date * 1000));
        }
        const actions = [
            downloadButton(manifest.files.length === 1 ? t('download') : t('downloadAll'), total, async onBytes => {
                await saveAll(api, record, key, manifest, onBytes);
                seen.add(record.id);
                card.querySelector('.badge.new')?.remove();
            }, 'primary')
        ];
        if (record.mode === 'link') {
            const linkKey = await core.recoverLinkKey(record, owner);
            actions.push(h('button', { type: 'button', onclick: e => copyText(linkUrl(record.id, linkKey), e.currentTarget) }, t('copyLink')));
        }
        actions.push(remove);
        if (manifest.source === 'email') {
            badges.push(h('span', { class: 'badge' }, '✉ ' + t('viaEmail')));
        }
        card.append(
            h('header', {}, badges, h('span', {}, meta.join(' · '))),
            senderLine(manifest.sender),
            manifest.note ? h('blockquote', {}, manifest.note) : null,
            fileList(manifest, record, key, api),
            h('div', { class: 'row' }, actions)
        );
    } catch (e) {
        card.append(h('header', {}, badges, h('span', {}, meta.join(' · '))), errorBox(e), h('div', { class: 'row' }, remove));
    }
    return card;
}

/* ---------- start ---------- */

if (!globalThis.crypto || !globalThis.crypto.subtle) {
    render(errorBox(t('errBrowser')));
} else {
    ({ upload: uploadPage, download: downloadPage, owner: ownerPage })[config.page]();
}
