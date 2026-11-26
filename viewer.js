const $ = (id) => document.getElementById(id);

(async () => {
  const shot = await chrome.runtime.sendMessage({ type: 'get' });
  if (!shot) return;

  const blob = await (await fetch(shot.image)).blob();
  const url = URL.createObjectURL(blob);

  $('empty').hidden = true;
  $('shot').src = url;
  $('shot').hidden = false;
  $('source').textContent = shot.source;
  $('dims').textContent = `${shot.width} x ${shot.height} - ${Math.round(blob.size / 1024)} KB`;
  document.title = shot.name;

  $('zoom').onclick = (e) => {
    const actual = $('shot').classList.toggle('actual');
    e.target.textContent = actual ? 'Fit width' : 'Actual size';
  };

  let resetLabel;
  const copy = async () => {
    const button = $('copy');
    clearTimeout(resetLabel);
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      button.textContent = 'Copied';
      resetLabel = setTimeout(() => (button.textContent = 'Copy'), 2000);
    } catch (err) {
      // Kept until the next click, a failed automatic copy is easy to miss.
      console.error(err);
      button.textContent = 'Copy failed';
    }
  };
  $('copy').onclick = copy;

  // A fresh capture goes straight to the clipboard. Chrome only lets a focused
  // document write to it, so if the window lost focus while capturing, copy
  // once it is back. A reloaded viewer gets the same shot without the flag.
  if (shot.fresh) {
    if (document.hasFocus()) copy();
    else window.addEventListener('focus', copy, { once: true });
  }

  $('download').onclick = () => {
    const a = document.createElement('a');
    a.href = url;
    a.download = shot.name;
    a.click();
  };
})();
