function resize({ handle, container, key, variable, initial, range, position, unit, smaller, larger, step }, environment) {
  const { document, localStorage, ResizeObserver } = environment;
  const divider = document.getElementById(handle);
  const layout = document.getElementById(container);
  if (!divider || !layout) return;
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
    if (event.pointerId === pointer) save(position(event, layout.getBoundingClientRect()));
  };
  divider.onlostpointercapture = () => {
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
  return () => apply(preference);
}

export function installReviewDividers(environment = globalThis) {
  const numericProperty = (layout, name) => Number.parseInt(layout.style?.getPropertyValue?.(name) || '', 10) || 0;
  const clampSidebar = resize({
    handle: 'sidebar-divider', container: 'workspace', key: 'ktdif.sidebarWidth',
    variable: '--sidebar-width', initial: 264, unit: 'px',
    range: layout => {
      const other = layout.classList?.contains('inspector-open') ? numericProperty(layout, '--inspector-width') + 10 : 5;
      const available = Math.floor(layout.clientWidth - other - 320);
      const max = Math.max(190, Math.min(540, Math.floor(layout.clientWidth * 0.45), available > 0 ? available : 540));
      return [190, max];
    },
    position: (event, box) => event.clientX - box.left,
    smaller: 'ArrowLeft', larger: 'ArrowRight', step: 16,
  }, environment);
  const clampHistory = resize({
    handle: 'history-divider', container: 'sidebar', key: 'ktdif.historyHeight',
    variable: '--history-height', initial: 44, unit: '%',
    range: () => [20, 80],
    position: (event, box) => 100 * (event.clientY - box.top) / box.height,
    smaller: 'ArrowUp', larger: 'ArrowDown', step: 5,
  }, environment);
  const clampInspector = resize({
    handle: 'inspector-divider', container: 'workspace', key: 'ktdif.inspectorWidth',
    variable: '--inspector-width', initial: 420, unit: 'px',
    range: layout => {
      const other = layout.classList?.contains('sidebar-open') ? numericProperty(layout, '--sidebar-width') + 10 : 5;
      const available = Math.floor(layout.clientWidth - other - 320);
      const max = Math.max(280, Math.min(760, Math.floor(layout.clientWidth * 0.55), available > 0 ? available : 760));
      return [280, max];
    },
    position: (event, box) => (box.right ?? box.left + box.width) - event.clientX,
    smaller: 'ArrowRight', larger: 'ArrowLeft', step: 20,
  }, environment);
  return () => {
    clampSidebar?.();
    clampInspector?.();
    clampHistory?.();
  };
}
