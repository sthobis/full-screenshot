import { createEditor } from './editor.js';

const $ = (id) => document.getElementById(id);

const shot = await chrome.runtime.sendMessage({ type: 'get' });
if (shot) await open(shot);

async function open(shot) {
  const original = await (await fetch(shot.image)).blob();
  const src = new Image();
  src.src = URL.createObjectURL(original);
  await src.decode();

  $('empty').hidden = true;
  $('stage').hidden = false;
  $('source').textContent = shot.source;
  document.title = shot.name;

  const editor = createEditor({
    stage: $('stage'),
    ink: $('ink'),
    textbox: $('textbox'),
    toolbar: $('toolbar'),
    scroller: document.querySelector('main'),
    src,
    ratio: shot.ratio || 1,
    onChange: sync,
  });

  function sync() {
    const { w, h } = editor.size();
    $('dims').textContent = editor.edited()
      ? `${w} x ${h}`
      : `${w} x ${h} - ${Math.round(original.size / 1024)} KB`;
    const edit = $('edit');
    edit.setAttribute('aria-pressed', editor.active);
    edit.querySelector('span').textContent = editor.active ? 'Done' : 'Edit';
  }
  sync();
  $('edit').disabled = false;

  // What was last copied or downloaded, so closing the tab only warns about
  // markup that has not left it yet.
  let saved = editor.snapshot();
  const result = () => {
    const blob = editor.flatten().then((b) => b || original);
    saved = editor.snapshot();
    return blob;
  };

  let resetLabel;
  async function copy() {
    const button = $('copy');
    clearTimeout(resetLabel);
    try {
      // Handing over the promise keeps the click's permission to write while
      // a big marked up image is still encoding.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': result() })]);
      button.textContent = 'Copied';
      resetLabel = setTimeout(() => (button.textContent = 'Copy'), 2000);
    } catch (err) {
      // Kept until the next click, a failed automatic copy is easy to miss.
      console.error(err);
      button.textContent = 'Copy failed';
    }
  }

  async function download() {
    const blob = await result();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = shot.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  $('edit').onclick = () => editor.setActive(!editor.active);
  $('zoom').onclick = (e) => {
    const actual = $('stage').classList.toggle('actual');
    e.currentTarget.textContent = actual ? 'Fit width' : 'Actual size';
  };
  $('copy').onclick = copy;
  $('download').onclick = download;

  // A fresh capture goes straight to the clipboard. Chrome only lets a focused
  // document write to it, so if the window lost focus while capturing, copy
  // once it is back. A reloaded viewer gets the same shot without the flag.
  if (shot.fresh) {
    if (document.hasFocus()) copy();
    else window.addEventListener('focus', copy, { once: true });
  }

  addEventListener('keydown', (e) => {
    if (e.target.closest?.('input, textarea')) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'c' && !getSelection().toString()) {
      e.preventDefault();
      copy();
    } else if (mod && key === 's') {
      e.preventDefault();
      download();
    } else if (editor.key(e)) {
      e.preventDefault();
    }
  });
  addEventListener('keyup', (e) => editor.keyup(e));
  addEventListener('beforeunload', (e) => {
    if (editor.snapshot() !== saved) e.preventDefault();
  });
}
