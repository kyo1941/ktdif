function resize({ handle, container, key, variable, initial, range, position, unit, smaller, larger, step }, environment) {
  const { document, localStorage, ResizeObserver } = environment;
  const divider = document.getElementById(handle);
  const layout = document.getElementById(container);
  const saved = Number(localStorage.getItem(key));
  let preference = saved > 0 ? saved : initial;
  let pointer = null;

  function apply(value) {
    const [min, max] = range(layout);
    const adjusted = Math.round(Math.min(Math.max(value, min), max));
    layout.style.setProperty(variable, adjusted + unit);
    divider.setAttribute('aria-valuemin', min);
    divider.setAttribute('aria-valuemax', max);
    divider.setAttribute('aria-valuenow', adjusted);
    divider.setAttribute('aria-valuetext', adjusted + (unit === '%' ? '%' : ' ピクセル'));
    return adjusted;
  }

  function save(value) {
    preference = apply(value);
    localStorage.setItem(key, String(preference));
  }

  divider.onpointerdown = event => {
    if (event.button !== 0) return;
    event.preventDefault();
    divider.focus();
    pointer = event.pointerId;
    divider.setPointerCapture(pointer);
    divider.classList.add('resizing');
  };
  divider.onpointermove = event => {
    if (event.pointerId === pointer) preference = apply(position(event, layout.getBoundingClientRect()));
  };
  divider.onlostpointercapture = () => {
    if (pointer !== null) localStorage.setItem(key, String(preference));
    pointer = null;
    divider.classList.remove('resizing');
  };
  divider.ondblclick = () => save(initial);
  divider.onkeydown = event => {
    const visible = Number(divider.getAttribute('aria-valuenow'));
    if (event.key === smaller) save(visible - step);
    else if (event.key === larger) save(visible + step);
    else if (event.key === 'Home') save(range(layout)[0]);
    else if (event.key === 'End') save(range(layout)[1]);
    else return;
    event.preventDefault();
  };
  new ResizeObserver(() => apply(preference)).observe(layout);
  apply(preference);
}

export function installReviewDividers(environment = globalThis) {
  resize({
    handle: 'sidebar-divider', container: 'workspace', key: 'ktdif.sidebarWidth',
    variable: '--sidebar-width', initial: 304, unit: 'px',
    range: layout => [190, Math.max(190, Math.min(720, Math.floor(layout.clientWidth * .55)))],
    position: (event, box) => event.clientX - box.left,
    smaller: 'ArrowLeft', larger: 'ArrowRight', step: 16,
  }, environment);
  resize({
    handle: 'history-divider', container: 'sidebar', key: 'ktdif.historyHeight',
    variable: '--history-height', initial: 55, unit: '%',
    range: () => [20, 80],
    position: (event, box) => 100 * (event.clientY - box.top) / box.height,
    smaller: 'ArrowUp', larger: 'ArrowDown', step: 5,
  }, environment);
}
