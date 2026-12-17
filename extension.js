const vscode = require('vscode');
const path = require('path');
const fs = require('fs');

const VIEW_TYPE = 'mdToggleViewer.editor';

let backgroundsCache = null;

function loadBackgrounds(extensionUri) {
  if (backgroundsCache) return backgroundsCache;
  const dir = path.join(extensionUri.fsPath, 'media', 'backgrounds');
  try {
    const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
    backgroundsCache = index.map((item) => ({
      id: item.id,
      name: item.name,
      dataUrl: 'data:image/jpeg;base64,' + fs.readFileSync(path.join(dir, item.file)).toString('base64')
    }));
  } catch (_) {
    backgroundsCache = [];
  }
  return backgroundsCache;
}

function nonce() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) out += chars.charAt(Math.floor(Math.random() * chars.length));
  return out;
}

class ToggleEditorProvider {
  constructor(context) {
    this.context = context;
    this.mediaRoot = vscode.Uri.joinPath(context.extensionUri, 'media');
  }

  async resolveCustomTextEditor(document, webviewPanel) {
    const webview = webviewPanel.webview;
    const docDir = vscode.Uri.joinPath(document.uri, '..');

    const roots = [this.mediaRoot, docDir];
    for (const folder of vscode.workspace.workspaceFolders || []) roots.push(folder.uri);
    webview.options = { enableScripts: true, localResourceRoots: roots };

    let lastFromWebview = null;
    let applying = false;

    const sendUpdate = (text) => {
      webview.postMessage({ type: 'update', text });
    };

    const applyFromWebview = async (text) => {
      if (text === document.getText()) return;
      lastFromWebview = text;
      const edit = new vscode.WorkspaceEdit();
      const fullRange = new vscode.Range(
        document.positionAt(0),
        document.positionAt(document.getText().length)
      );
      edit.replace(document.uri, fullRange, text);
      applying = true;
      try {
        await vscode.workspace.applyEdit(edit);
      } finally {
        applying = false;
      }
    };

    const messageSub = webview.onDidReceiveMessage(async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      switch (msg.type) {
        case 'ready': {
          const cfg = vscode.workspace.getConfiguration('mdToggleViewer', document.uri);
          const startMode = cfg.get('startMode', 'preview');
          webview.postMessage({
            type: 'init',
            text: document.getText(),
            baseUri: webview.asWebviewUri(docDir).toString(),
            fileName: path.basename(document.fileName),
            startMode,
            backgrounds: loadBackgrounds(this.context.extensionUri)
          });
          break;
        }
        case 'edit': {
          if (typeof msg.text === 'string') await applyFromWebview(msg.text);
          break;
        }
        case 'save': {
          if (typeof msg.text === 'string') await applyFromWebview(msg.text);
          await document.save();
          break;
        }
        case 'saveVideo': {
          try {
            const baseName = path.basename(document.fileName, path.extname(document.fileName));
            const ext = msg.ext === 'mp4' ? 'mp4' : 'webm';
            const defaultUri = vscode.Uri.joinPath(docDir, baseName + '-scroll.' + ext);
            const target = await vscode.window.showSaveDialog({
              defaultUri,
              filters: ext === 'mp4' ? { 'Video MP4': ['mp4'] } : { 'Video WebM': ['webm'] },
              saveLabel: 'Guardar video',
              title: 'Guardar video de scroll'
            });
            if (!target) {
              webview.postMessage({ type: 'videoResult', ok: false, canceled: true });
              break;
            }
            const b64 = String(msg.dataBase64 || '');
            if (!b64) throw new Error('El video llegó vacío.');
            await vscode.workspace.fs.writeFile(target, Buffer.from(b64, 'base64'));
            webview.postMessage({ type: 'videoResult', ok: true, path: target.fsPath });
            vscode.window
              .showInformationMessage('Video guardado: ' + path.basename(target.fsPath), 'Abrir video')
              .then((choice) => {
                if (choice === 'Abrir video') vscode.commands.executeCommand('vscode.open', target);
              });
          } catch (err) {
            webview.postMessage({
              type: 'videoResult',
              ok: false,
              error: String((err && err.message) || err)
            });
          }
          break;
        }
        case 'saveImage': {
          try {
            const baseName = path.basename(document.fileName, path.extname(document.fileName));
            const suffix =
              msg.kind === 'full'
                ? '-completo.png'
                : msg.kind === 'crop'
                  ? '-recorte.png'
                  : '-captura.png';
            const defaultUri = vscode.Uri.joinPath(docDir, baseName + suffix);
            const target = await vscode.window.showSaveDialog({
              defaultUri,
              filters: { 'Imagen PNG': ['png'] },
              saveLabel: 'Guardar imagen',
              title: 'Guardar captura del Markdown'
            });
            if (!target) {
              webview.postMessage({ type: 'imageResult', ok: false, canceled: true });
              break;
            }
            const b64 = String(msg.dataUrl || '').replace(/^data:image\/png;base64,/, '');
            if (!b64) throw new Error('La imagen llegó vacía.');
            await vscode.workspace.fs.writeFile(target, Buffer.from(b64, 'base64'));
            webview.postMessage({ type: 'imageResult', ok: true, path: target.fsPath });
            vscode.window
              .showInformationMessage('Imagen guardada: ' + path.basename(target.fsPath), 'Abrir imagen')
              .then((choice) => {
                if (choice === 'Abrir imagen') vscode.commands.executeCommand('vscode.open', target);
              });
          } catch (err) {
            webview.postMessage({
              type: 'imageResult',
              ok: false,
              error: String((err && err.message) || err)
            });
          }
          break;
        }
      }
    });

    const changeSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() !== document.uri.toString()) return;
      if (applying) return;
      const text = document.getText();
      if (lastFromWebview !== null && text === lastFromWebview) return;
      lastFromWebview = text;
      sendUpdate(text);
    });

    webviewPanel.onDidDispose(() => {
      messageSub.dispose();
      changeSub.dispose();
    });

    webview.html = this.getHtml(webview, document);
  }

  getHtml(webview, document) {
    const n = nonce();
    const uri = (file) => webview.asWebviewUri(vscode.Uri.joinPath(this.mediaRoot, file)).toString();
    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} https: data: blob:`,
      `font-src ${webview.cspSource}`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `connect-src ${webview.cspSource} https: data: blob:`,
      `script-src 'nonce-${n}'`
    ].join('; ');

    // CSS is inlined: the image exporter clones the document and needs the styles
    // available without an extra network/resource request.
    const css = fs.readFileSync(path.join(this.mediaRoot.fsPath, 'style.css'), 'utf8');

    return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>${css}</style>
<title>${document.fileName.split(/[\\/]/).pop()}</title>
</head>
<body>
  <header id="toolbar">
    <div class="switch" role="tablist" aria-label="Modo de visualización">
      <button id="btn-preview" role="tab" aria-selected="true" title="Ver renderizado (Ctrl/Cmd+Alt+E)">
        <span class="ico">&#128065;</span> Vista
      </button>
      <button id="btn-edit" role="tab" aria-selected="false" title="Editar Markdown (Ctrl/Cmd+Alt+E)">
        <span class="ico">&#9998;</span> Edición
      </button>
    </div>
    <span id="dirty" class="hidden">&#9679; Sin guardar</span>
    <span class="spacer"></span>
    <button id="btn-theme" class="secondary" title="Alternar tema claro/oscuro">
      <span class="ico" id="btn-theme-ico">&#9790;</span> <span id="btn-theme-label">Oscuro</span>
    </button>
    <button id="btn-image" class="secondary" title="Estudio de imagen: fondo, recorte y exportar PNG">
      <span class="ico">&#128247;</span> Imagen
    </button>
    <button id="btn-save" class="secondary hidden" title="Guardar (Ctrl/Cmd+S)">Guardar</button>
  </header>
  <main id="preview" class="pane"></main>
  <main id="editor-pane" class="pane hidden">
    <div id="editor-wrap">
      <pre id="editor-highlight" aria-hidden="true"><code id="editor-highlight-code"></code></pre>
      <textarea id="editor" spellcheck="false" autocomplete="off" autocapitalize="off" wrap="off"></textarea>
    </div>
  </main>
  <div id="image-overlay" class="hidden"></div>
  <script nonce="${n}" src="${uri('marked.umd.js')}"></script>
  <script nonce="${n}" src="${uri('purify.min.js')}"></script>
  <script nonce="${n}" src="${uri('html2canvas.min.js')}"></script>
  <script nonce="${n}" src="${uri('fix-webm-duration.js')}"></script>
  <script nonce="${n}" src="${uri('main.js')}"></script>
</body>
</html>`;
  }
}

function activate(context) {
  const provider = new ToggleEditorProvider(context);

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: false
    }),
    vscode.commands.registerCommand('mdToggleViewer.open', async (uri) => {
      let target = uri;
      if (!target) {
        const active = vscode.window.activeTextEditor;
        if (active) target = active.document.uri;
        else if (vscode.window.tabGroups.activeTabGroup.activeTab?.input?.uri) {
          target = vscode.window.tabGroups.activeTabGroup.activeTab.input.uri;
        }
      }
      if (!target) {
        vscode.window.showWarningMessage('Abre un archivo .md primero.');
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', target, VIEW_TYPE);
    }),
    vscode.commands.registerCommand('mdToggleViewer.setDefault', async () => {
      const cfg = vscode.workspace.getConfiguration('workbench');
      const assoc = { ...(cfg.get('editorAssociations') || {}) };
      assoc['*.md'] = VIEW_TYPE;
      assoc['*.markdown'] = VIEW_TYPE;
      await cfg.update('editorAssociations', assoc, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(
        'Listo: los .md se abrirán con Markdown Toggle. Si un archivo ya estaba abierto, ciérralo y vuelve a abrirlo.'
      );
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
