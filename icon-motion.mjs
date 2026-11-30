function enableIconMotion(attach, effects) {
  const controls = new WeakMap();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let sequence = 0;

  function start(control) {
    if (reduced.matches) return;
    let controller = controls.get(control);
    if (!controller) {
      const use = control.querySelector('use[href^="#kubai-"]');
      if (!use) return;
      const id = use.getAttribute('href').slice(1);
      const symbol = document.getElementById(id);
      const effect = effects[id.slice('kubai-'.length)];
      if (!symbol || !effect) return;
      const svg = use.ownerSVGElement;
      svg.setAttribute('viewBox', symbol.getAttribute('viewBox'));
      svg.innerHTML = symbol.innerHTML.replaceAll(id + '-', `motion-${++sequence}-`);
      controller = attach(svg, effect);
      controls.set(control, controller);
    }
    controller.hover(true);
  }

  // Delegate so controls rendered after a route change work on first interaction.
  for (const type of ['pointerover', 'pointerout', 'focusin', 'focusout', 'pointerdown', 'pointerup', 'pointercancel']) {
    document.addEventListener(type, event => {
      const control = event.target.closest?.('a, button, summary');
      if (!control || control.contains(event.relatedTarget)) return;
      if (type === 'focusin' && control.matches(':focus-visible') ||
          type === 'pointerover' && event.pointerType !== 'touch' ||
          type === 'pointerdown' && event.pointerType === 'touch') {
        start(control);
      } else if (type === 'pointerout' || type === 'focusout' || type === 'pointercancel' ||
                 type === 'pointerup' && event.pointerType === 'touch') {
        controls.get(control)?.hover(false);
      }
    });
  }
}
