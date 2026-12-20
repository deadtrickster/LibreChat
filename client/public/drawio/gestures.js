/**
 * Gestures for the draw.io viewer page (viewer.html): pinch to zoom, drag to
 * pan, two fingers to pan too, double-tap to fit.
 *
 * A plain script, not a module, so the page can load it with a <script> tag
 * and the app's tests can load the very same file and drive the pointer
 * handlers in jsdom - the math and the handlers under test are the ones that
 * ship.
 */
(function (root) {
	'use strict';

	var MIN_SCALE = 0.05;
	var MAX_SCALE = 8;
	/** A second tap this soon and this close to the first is a double-tap. */
	var DOUBLE_TAP_MS = 300;
	var DOUBLE_TAP_SLOP = 24;
	/** A finger that moved more than this pan, and is not a tap. */
	var TAP_SLOP = 8;

	function clamp(value, min, max) {
		return Math.max(min, Math.min(max, value));
	}

	function distance(a, b) {
		var dx = a.x - b.x;
		var dy = a.y - b.y;
		return Math.sqrt(dx * dx + dy * dy);
	}

	function midpoint(a, b) {
		return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
	}

	/**
	 * Fit the diagram to the box: down to its width, never up, so a two-shape
	 * drawing does not stretch into a banner. A diagram taller than the box
	 * keeps that readable width and is panned.
	 */
	function fit(view, box) {
		var scale = view.width > 0 && box.w > 0 ? Math.min(1, box.w / view.width) : 1;
		view.fit = clamp(scale, MIN_SCALE, MAX_SCALE);
		view.scale = view.fit;
		view.x = (box.w - view.width * view.scale) / 2;
		view.y = Math.max(0, (box.h - view.height * view.scale) / 2);
		return view;
	}

	/** Zoom by `factor` keeping the point (cx, cy) of the box still. */
	function zoomAt(view, factor, cx, cy) {
		var next = clamp(view.scale * factor, MIN_SCALE, MAX_SCALE);
		var ratio = next / view.scale;
		view.x = cx - (cx - view.x) * ratio;
		view.y = cy - (cy - view.y) * ratio;
		view.scale = next;
		return view;
	}

	function pan(view, dx, dy) {
		view.x += dx;
		view.y += dy;
		return view;
	}

	/**
	 * Bind the pointer, wheel and double-tap handlers to `stage`.
	 *
	 * `getView` returns the live view (`scale`, `x`, `y`, `width`, `height`),
	 * which the handlers change in place. `box` returns the stage's size.
	 * Nothing here listens outside the stage: a wheel over the page scrolls
	 * the page, and a touch outside the frame never reaches this document.
	 */
	function attach(opts) {
		var stage = opts.stage;
		var getView = opts.getView;
		var box = opts.box;
		var isActive = opts.isActive || function () { return true; };
		var onChange = opts.onChange || function () {};
		var onScale = opts.onScale || function () {};
		var onWheel = opts.onWheel || function () {};
		var pointers = [];
		var pinchStart = null;
		var lastPinchMid = null;
		var lastTap = null;

		function changed() {
			onChange();
			onScale();
		}

		function find(id) {
			for (var i = 0; i < pointers.length; i++) {
				if (pointers[i].id === id) {
					return pointers[i];
				}
			}
			return null;
		}

		function copy(list) {
			return list.map(function (p) {
				return { id: p.id, x: p.x, y: p.y };
			});
		}

		function onDown(event) {
			if (!isActive()) {
				return;
			}
			if (stage.setPointerCapture) {
				try {
					stage.setPointerCapture(event.pointerId);
				} catch (e) {
					/* a synthetic event has no pointer to capture */
				}
			}
			pointers.push({
				id: event.pointerId,
				x: event.clientX,
				y: event.clientY,
				startX: event.clientX,
				startY: event.clientY,
				startTime: Date.now()
			});
			if (pointers.length === 2) {
				var pair = copy(pointers);
				pinchStart = { distance: distance(pair[0], pair[1]), scale: getView().scale };
				lastPinchMid = midpoint(pair[0], pair[1]);
			}
		}

		function onMove(event) {
			if (!isActive()) {
				return;
			}
			var pointer = find(event.pointerId);
			if (pointer == null) {
				return;
			}
			var dx = event.clientX - pointer.x;
			var dy = event.clientY - pointer.y;
			pointer.x = event.clientX;
			pointer.y = event.clientY;

			if (pointers.length === 1) {
				pan(getView(), dx, dy);
				changed();
				return;
			}
			if (pointers.length === 2 && pinchStart != null) {
				var pair = copy(pointers);
				var mid = midpoint(pair[0], pair[1]);
				var spread = pinchStart.distance > 0 ? distance(pair[0], pair[1]) : 0;
				if (spread > 0) {
					var target = clamp(
						pinchStart.scale * (spread / pinchStart.distance),
						MIN_SCALE,
						MAX_SCALE
					);
					zoomAt(getView(), target / getView().scale, lastPinchMid.x, lastPinchMid.y);
				}
				pan(getView(), mid.x - lastPinchMid.x, mid.y - lastPinchMid.y);
				lastPinchMid = mid;
				changed();
			}
		}

		function onUp(event) {
			var pointer = find(event.pointerId);
			if (pointer == null) {
				return;
			}
			var tap =
				pointers.length === 1 &&
				Date.now() - pointer.startTime < DOUBLE_TAP_MS &&
				distance(pointer, { x: pointer.startX, y: pointer.startY }) < TAP_SLOP;
			pointers = pointers.filter(function (p) {
				return p.id !== event.pointerId;
			});
			if (pointers.length < 2) {
				pinchStart = null;
				lastPinchMid = null;
			}
			if (!tap || !isActive()) {
				return;
			}
			var now = Date.now();
			if (
				lastTap != null &&
				now - lastTap.time < DOUBLE_TAP_MS &&
				distance(pointer, lastTap) < DOUBLE_TAP_SLOP
			) {
				lastTap = null;
				fit(getView(), box());
				changed();
				return;
			}
			lastTap = { time: now, x: pointer.startX, y: pointer.startY };
		}

		function onUpCancel(event) {
			pointers = pointers.filter(function (p) {
				return p.id !== event.pointerId;
			});
			lastTap = null;
			if (pointers.length < 2) {
				pinchStart = null;
				lastPinchMid = null;
			}
		}

		function onWheelEvent(event) {
			if (!isActive()) {
				return;
			}
			event.preventDefault();
			if (event.ctrlKey || event.metaKey) {
				var rect = stage.getBoundingClientRect();
				zoomAt(
					getView(),
					event.deltaY < 0 ? 1.1 : 0.9,
					event.clientX - rect.left,
					event.clientY - rect.top
				);
				changed();
				return;
			}
			onWheel(event.deltaX, event.deltaY);
		}

		stage.addEventListener('pointerdown', onDown);
		stage.addEventListener('pointermove', onMove);
		stage.addEventListener('pointerup', onUp);
		stage.addEventListener('pointercancel', onUpCancel);
		stage.addEventListener('wheel', onWheelEvent, { passive: false });

		return {
			destroy: function () {
				stage.removeEventListener('pointerdown', onDown);
				stage.removeEventListener('pointermove', onMove);
				stage.removeEventListener('pointerup', onUp);
				stage.removeEventListener('pointercancel', onUpCancel);
				stage.removeEventListener('wheel', onWheelEvent);
			}
		};
	}

	root.DrawioGestures = {
		MIN_SCALE: MIN_SCALE,
		MAX_SCALE: MAX_SCALE,
		DOUBLE_TAP_MS: DOUBLE_TAP_MS,
		fit: fit,
		zoomAt: zoomAt,
		pan: pan,
		attach: attach
	};
})(typeof globalThis !== 'undefined' ? globalThis : this);
