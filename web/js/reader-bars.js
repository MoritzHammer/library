// Handy und Tablet: Beim Weiterlesen verschwinden die Leisten des Readers, unten bleibt eine Zeile mit der Stelle.
// Ein Tipp darauf, Zurückscrollen oder das Ende des Kapitels holt sie zurück. Safari meldet Tipps aus dem
// Kapitelrahmen nicht nach außen, deshalb liegt der sichere Weg zurück außerhalb des Rahmens.

const SMALL = window.matchMedia('(max-width: 960px)');
const STEP = 24;

export function mountReaderBars({ shell, frame, showBtn }) {
  let last = 0;
  let doc = null;

  const setQuiet = (quiet) => {
    if (shell.classList.contains('is-quiet') === quiet) return;
    const before = frame.getBoundingClientRect().top;
    shell.classList.toggle('is-quiet', quiet);
    // Der Rahmen rückt nach oben oder unten, der Text bleibt für das Auge stehen.
    const win = frame.contentWindow;
    if (win && !frame.hidden) {
      win.scrollBy(0, frame.getBoundingClientRect().top - before);
      last = win.scrollY;
    }
  };
  const onTap = () => {
    if (SMALL.matches && !doc.getSelection()?.toString()) setQuiet(!shell.classList.contains('is-quiet'));
  };
  const watch = () => {
    if (frame.hidden || !SMALL.matches) {
      setQuiet(false);
      return;
    }
    const win = frame.contentWindow;
    if (win.document !== doc) {
      doc = win.document;
      doc.addEventListener('click', onTap);
      last = win.scrollY;
    }
    const moved = win.scrollY - last;
    if (win.scrollY + win.innerHeight >= doc.documentElement.scrollHeight - 2) setQuiet(false);
    else if (moved > STEP) setQuiet(true);
    else if (moved < -STEP) setQuiet(false);
    if (Math.abs(moved) > STEP) last = win.scrollY;
  };
  const onShow = () => {
    setQuiet(false);
    shell.querySelector('.reader-bar a, .reader-bar button')?.focus();
  };

  showBtn.addEventListener('click', onShow);
  const timer = setInterval(watch, 300);
  return { stop() { clearInterval(timer); doc?.removeEventListener('click', onTap); } };
}
