/**
 * Selecting cells in the draw.io viewer page (viewer.html): tag every drawn cell with its id,
 * outline the selected ones, and report taps, long-presses, right-clicks, keys and the drag of a
 * selected shape to the host. The host owns the selection; this page only draws it.
 *
 * A plain script like gestures.js, so the app's tests can load the file that ships.
 */
(function (root) {
	'use strict';

	var CELL_ATTR = 'data-cell-id';
	var ON_ATTR = 'data-sel-on';
	var OUTLINE_ATTR = 'data-sel-outline';
	var TAP_SLOP = 8;
	var LONG_PRESS_MS = 500;

	/** Every drawn cell's shape and label carry its id, so a click resolves with `closest`. */
	function annotate(graph) {
		var count = 0;
		var model = graph.getModel();
		graph.view.states.visit(function (_key, state) {
			var cell = state.cell;
			if (cell == null || cell.id == null || !(model.isVertex(cell) || model.isEdge(cell))) {
				return;
			}
			[state.shape, state.text].forEach(function (part) {
				if (part != null && part.node != null) {
					part.node.setAttribute(CELL_ATTR, String(cell.id));
					count += 1;
				}
			});
		});
		return count;
	}

	/** The id of the cell under a pointer: the drawn node first, then drawio's own hit test. */
	function cellAt(graph, scale, clientX, clientY, target) {
		var node = target && target.closest ? target.closest('[' + CELL_ATTR + ']') : null;
		if (node != null) {
			return node.getAttribute(CELL_ATTR);
		}
		if (graph == null || graph.container == null) {
			return null;
		}
		var rect = graph.container.getBoundingClientRect();
		var cell = graph.getCellAt((clientX - rect.left) / scale, (clientY - rect.top) / scale);
		return cell != null && cell.id != null ? String(cell.id) : null;
	}

	function partsOf(graph, id) {
		var cell = graph.getModel().getCell(id);
		var state = cell != null ? graph.view.getState(cell) : null;
		if (state == null) {
			return null;
		}
		var nodes = [];
		[state.shape, state.text].forEach(function (part) {
			if (part != null && part.node != null) {
				nodes.push(part.node);
			}
		});
		return { cell: cell, state: state, nodes: nodes };
	}

	/**
	 * `opts`: `stage` (the element pointers land on), `getGraph()`, `getScale()` (the page's own
	 * zoom), `isLoaded()`, `post(msg)`, and `overlay`, the unclipped layer outlines are drawn on.
	 */
	function attach(opts) {
		var stage = opts.stage;
		var doc = stage.ownerDocument;
		var mode = false;
		var selected = [];
		var press = null;
		var timer = null;

		function graph() {
			return opts.getGraph();
		}

		function clearTimer() {
			if (timer != null) {
				clearTimeout(timer);
				timer = null;
			}
		}

		function draw() {
			var g = graph();
			Array.prototype.slice
				.call(doc.querySelectorAll('[' + OUTLINE_ATTR + ']'))
				.forEach(function (el) {
					el.parentNode.removeChild(el);
				});
			Array.prototype.slice.call(doc.querySelectorAll('[' + ON_ATTR + ']')).forEach(function (el) {
				el.removeAttribute(ON_ATTR);
			});
			if (g == null || g.container == null) {
				return;
			}
			/* Outlines go on a layer that does not clip: drawio's container cuts at the drawing's edge. */
			var host = opts.overlay || g.container;
			if (doc.defaultView.getComputedStyle(host).position === 'static') {
				host.style.position = 'relative';
			}
			selected.forEach(function (id) {
				var parts = partsOf(g, id);
				if (parts == null) {
					return;
				}
				parts.nodes.forEach(function (node) {
					node.setAttribute(ON_ATTR, '');
				});
				/* Where the shape is drawn, not where the model says: the viewer crops the page. */
				var drawn = parts.nodes[0].getBoundingClientRect();
				var origin = host.getBoundingClientRect();
				var scale = opts.getScale() || 1;
				var box = doc.createElement('div');
				box.setAttribute(OUTLINE_ATTR, id);
				box.style.cssText =
					'position:absolute;pointer-events:none;box-sizing:border-box;border-radius:4px;' +
					'border:2px solid #2563eb;box-shadow:0 0 0 2px rgba(255,255,255,.7);' +
					'left:' + ((drawn.left - origin.left) / scale - 4) + 'px;' +
					'top:' + ((drawn.top - origin.top) / scale - 4) + 'px;' +
					'width:' + (drawn.width / scale + 8) + 'px;' +
					'height:' + (drawn.height / scale + 8) + 'px;';
				host.appendChild(box);
			});
		}

		function moveGhost(dx, dy) {
			var g = graph();
			selected.forEach(function (id) {
				var parts = g != null ? partsOf(g, id) : null;
				if (parts == null || !g.getModel().isVertex(parts.cell)) {
					return;
				}
				parts.nodes.forEach(function (node) {
					if (dx === 0 && dy === 0) {
						node.removeAttribute('transform');
					} else {
						node.setAttribute('transform', 'translate(' + dx + ',' + dy + ')');
					}
				});
			});
			Array.prototype.slice
				.call(doc.querySelectorAll('[' + OUTLINE_ATTR + ']'))
				.forEach(function (el) {
					el.style.transform = dx === 0 && dy === 0 ? '' : 'translate(' + dx + 'px,' + dy + 'px)';
				});
		}

		function isSelectedVertex(id) {
			var g = graph();
			if (id == null || g == null || selected.indexOf(id) < 0) {
				return false;
			}
			var cell = g.getModel().getCell(id);
			return cell != null && g.getModel().isVertex(cell);
		}

		function onDown(event) {
			if (!mode || !opts.isLoaded()) {
				return;
			}
			clearTimer();
			if (press != null || event.button === 2) {
				/* A second finger is a pinch: whatever the first one was doing, it is not a tap. */
				press = null;
				return;
			}
			var g = graph();
			var id = cellAt(g, opts.getScale(), event.clientX, event.clientY, event.target);
			var touch = event.pointerType === 'touch' || event.pointerType === 'pen';
			press = {
				pointer: event.pointerId,
				x: event.clientX,
				y: event.clientY,
				id: id,
				touch: touch,
				additive: event.shiftKey || event.ctrlKey || event.metaKey,
				drag: isSelectedVertex(id),
				moved: false,
				long: false
			};
			if (press.drag) {
				/* Dragging a selected shape moves it; the page does not pan under it. */
				event.stopPropagation();
			}
			if (touch) {
				var at = press;
				timer = setTimeout(function () {
					timer = null;
					if (press === at && !at.moved) {
						at.long = true;
						opts.post({ type: 'context', id: at.id, x: at.x, y: at.y, touch: true });
					}
				}, LONG_PRESS_MS);
			}
		}

		function onMove(event) {
			if (press == null || event.pointerId !== press.pointer) {
				return;
			}
			var dx = event.clientX - press.x;
			var dy = event.clientY - press.y;
			if (!press.moved && Math.sqrt(dx * dx + dy * dy) > TAP_SLOP) {
				press.moved = true;
				clearTimer();
			}
			if (press.drag) {
				event.stopPropagation();
				if (press.moved && !press.long) {
					var scale = opts.getScale();
					moveGhost(dx / scale, dy / scale);
				}
			}
		}

		function onUp(event) {
			if (press == null || event.pointerId !== press.pointer) {
				return;
			}
			var done = press;
			press = null;
			clearTimer();
			if (done.drag) {
				event.stopPropagation();
			}
			if (done.long) {
				return;
			}
			if (done.drag && done.moved) {
				var g = graph();
				var scale = opts.getScale() * (g != null ? g.view.scale : 1);
				var ids = selected.filter(isSelectedVertex);
				opts.post({
					type: 'drag',
					ids: ids,
					dx: Math.round(((event.clientX - done.x) / scale) * 100) / 100,
					dy: Math.round(((event.clientY - done.y) / scale) * 100) / 100
				});
				return;
			}
			if (!done.moved) {
				opts.post({
					type: 'pick',
					id: done.id,
					additive: done.additive || done.touch,
					touch: done.touch,
					x: done.x,
					y: done.y
				});
			}
		}

		function onCancel(event) {
			if (press != null && event.pointerId === press.pointer) {
				if (press.drag) {
					moveGhost(0, 0);
				}
				press = null;
				clearTimer();
			}
		}

		function onContext(event) {
			if (!mode) {
				return;
			}
			event.preventDefault();
			if (press != null && press.long) {
				return;
			}
			var id = cellAt(graph(), opts.getScale(), event.clientX, event.clientY, event.target);
			opts.post({ type: 'context', id: id, x: event.clientX, y: event.clientY, touch: false });
		}

		function onKey(event) {
			if (!mode) {
				return;
			}
			if (event.key === 'Escape' || event.key === 'a' || event.key === 'A') {
				event.preventDefault();
				opts.post({ type: 'key', key: event.key });
			}
		}

		stage.addEventListener('pointerdown', onDown, true);
		stage.addEventListener('pointermove', onMove, true);
		stage.addEventListener('pointerup', onUp, true);
		stage.addEventListener('pointercancel', onCancel, true);
		stage.addEventListener('contextmenu', onContext);
		doc.addEventListener('keydown', onKey);

		return {
			setMode: function (on) {
				mode = on === true;
				stage.classList.toggle('select-mode', mode);
				if (!mode) {
					press = null;
					clearTimer();
				}
			},
			setSelected: function (ids) {
				selected = Array.isArray(ids) ? ids.map(String) : [];
				draw();
			},
			/** After a render: tag the new drawing and outline the selection on it. */
			rendered: function () {
				var g = graph();
				var count = g != null ? annotate(g) : 0;
				draw();
				return count;
			},
			resetDrag: function () {
				moveGhost(0, 0);
			},
			destroy: function () {
				clearTimer();
				stage.removeEventListener('pointerdown', onDown, true);
				stage.removeEventListener('pointermove', onMove, true);
				stage.removeEventListener('pointerup', onUp, true);
				stage.removeEventListener('pointercancel', onCancel, true);
				stage.removeEventListener('contextmenu', onContext);
				doc.removeEventListener('keydown', onKey);
			}
		};
	}

	root.DrawioSelection = {
		CELL_ATTR: CELL_ATTR,
		ON_ATTR: ON_ATTR,
		LONG_PRESS_MS: LONG_PRESS_MS,
		annotate: annotate,
		cellAt: cellAt,
		attach: attach
	};
})(typeof globalThis !== 'undefined' ? globalThis : this);
