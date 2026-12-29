// Both chart renderers use absolute bar indices, with an exclusive end.
(function (host) {
  'use strict';
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const minBars = 3;

  function transform(total, span, scale, anchor, position) {
    const width = span.end - span.start;
    const count = clamp(Math.round(width / scale), Math.min(minBars, total), total);
    const start = clamp(Math.round(span.start + width * anchor - count * position), 0, total - count);
    return {start, end:start + count};
  }

  function bind(svg, total, getSpan, change) {
    const pointers = new Map();
    let gesture, dragged = false, animation = 0;
    const midpoint = ([a,b]) => b ? (a.clientX + b.clientX) / 2 : a.clientX;
    const distance = ([a,b]) => b ? Math.max(1, Math.hypot(a.clientX-b.clientX, a.clientY-b.clientY)) : 1;

    function begin() {
      // Measure the candles, excluding the fixed price labels on the right.
      const bars = svg.querySelectorAll('[data-bar]');
      if (!bars.length) return;
      const left = bars[0].getBoundingClientRect().left;
      const width = bars[bars.length-1].getBoundingClientRect().right - left;
      if (!width) return;
      const points = [...pointers.values()];
      const x = midpoint(points);
      gesture = {span:getSpan(), width, x, anchor:clamp((x-left)/width, 0, 1), distance:distance(points)};
    }

    function move() {
      animation = 0;
      const points = [...pointers.values()];
      const {span, anchor, width, x, distance:initial} = gesture;
      const position = anchor + (midpoint(points) - x) / width;
      change(transform(total, span, distance(points) / initial, anchor, position));
    }

    svg.addEventListener('pointerdown', e => {
      if (e.button !== 0 || pointers.size >= 2) return;
      if (!pointers.size) dragged = false;
      if (animation) { cancelAnimationFrame(animation); move(); }
      pointers.set(e.pointerId, e);
      begin();
      if (pointers.size === 2) {
        dragged = true;
        for (const id of pointers.keys()) svg.setPointerCapture(id);
      }
    });
    svg.addEventListener('pointermove', e => {
      if (!pointers.has(e.pointerId) || !gesture) return;
      if (!dragged && Math.abs(e.clientX - gesture.x) < 6) return;
      if (!dragged) svg.setPointerCapture(e.pointerId);
      dragged = true;
      pointers.set(e.pointerId, e);
      if (!animation) animation = requestAnimationFrame(move);
    });
    function finish(e) {
      if (e.type === 'lostpointercapture' && e.target !== svg) return;
      if (!pointers.has(e.pointerId)) return;
      if (animation) {
        cancelAnimationFrame(animation);
        if (e.type === 'pointerup') move();
        animation = 0;
      }
      pointers.delete(e.pointerId);
      if (pointers.size) begin();
      else gesture = null;
    }
    for (const type of ['pointerup','pointercancel','lostpointercapture']) svg.addEventListener(type, finish);
    svg.addEventListener('click', e => {
      if (dragged) e.stopPropagation();
    });
  }

  const api = {transform, bind, minBars};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else host.PatternChartControls = api;
})(globalThis);
