function enableIconMotion(attach, effects) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const controllers = new WeakMap();
  const loops = new Set();
  let sequence = 0;

  // A route change can remove a hovered icon without a pointerout event.
  const removals = new MutationObserver(() => {
    for (const svg of loops) if (!svg.isConnected) stop(svg);
  });
  function stop(svg) {
    controllers.get(svg)?.hover(false);
    if (loops.delete(svg) && !loops.size) removals.disconnect();
  }
  reduced.addEventListener('change', () => {
    if (reduced.matches) for (const svg of loops) stop(svg);
  });

  function start(svg) {
    if (reduced.matches) return;
    // The sidebar and reader replace their SVG when toggled.
    let controller = controllers.get(svg);
    if (!controller) {
      const use = svg.querySelector('use[href^="#kubai-"]');
      if (!use) return;
      const id = use.getAttribute('href').slice(1);
      const symbol = document.getElementById(id);
      const effect = effects[id.slice('kubai-'.length)];
      if (!symbol || !effect) return;
      // Each instance needs its own paths and unique mask IDs.
      svg.setAttribute('viewBox', symbol.getAttribute('viewBox'));
      svg.innerHTML = symbol.innerHTML.replaceAll(id + '-', `motion-${++sequence}-`);
      controller = attach(svg, effect);
      controllers.set(svg, controller);
    }
    if (controller.loops) {
      if (!loops.size) removals.observe(document.body, { childList: true, subtree: true });
      loops.add(svg);
    }
    controller.hover(true);
  }

  // Delegate to support controls rendered after navigation or data refresh.
  for (const type of ['pointerover', 'pointerout', 'focusin', 'focusout', 'pointerdown', 'pointerup', 'pointercancel']) {
    document.addEventListener(type, event => {
      const control = event.target.closest?.('a, button:enabled, summary, .icon-field');
      if (!control || control.contains(event.relatedTarget)) return;
      const svg = control.querySelector(':scope > svg.kubai-icon');
      if (!svg) return;
      if (type === 'focusin' && event.target.matches(':focus-visible') ||
          type === 'pointerover' && event.pointerType !== 'touch' ||
          type === 'pointerdown' && event.pointerType === 'touch') {
        start(svg);
      } else if (type === 'pointerout' || type === 'focusout' || type === 'pointercancel' ||
                 type === 'pointerup' && event.pointerType === 'touch') {
        stop(svg);
      }
    });
  }
}
