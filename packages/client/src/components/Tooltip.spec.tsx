import React from 'react';
import '@testing-library/jest-dom';
import * as Ariakit from '@ariakit/react';
import { act, render, screen, fireEvent, createEvent, waitFor } from '@testing-library/react';
import { TooltipAnchor } from './Tooltip';

describe('TooltipAnchor', () => {
  /** Message rows mount hundreds of anchors in one commit; an anchor that renders its provider
   *  tree again once its own element attaches doubles the cost of that whole commit. */
  describe('render cost', () => {
    test.each(['top', 'right'] as const)(
      'renders a %s anchor once on mount in a left-to-right layout',
      (side) => {
        const provider = jest.spyOn(Ariakit, 'TooltipProvider');
        render(
          <TooltipAnchor description="Once" aria-label="Once" side={side}>
            <span>icon</span>
          </TooltipAnchor>,
        );

        expect(screen.getByLabelText('Once')).toBeInTheDocument();
        expect(provider).toHaveBeenCalledTimes(1);
      },
    );

    test('opens its tooltip without rendering the anchor again', async () => {
      const provider = jest.spyOn(Ariakit, 'TooltipProvider');
      render(
        <TooltipAnchor description="Opens" aria-label="Opens">
          <span>icon</span>
        </TooltipAnchor>,
      );

      const anchor = screen.getByLabelText('Opens');
      fireEvent.mouseEnter(anchor);
      fireEvent.mouseMove(anchor);

      expect(await screen.findByRole('tooltip', undefined, { timeout: 3000 })).toHaveTextContent(
        'Opens',
      );
      expect(provider).toHaveBeenCalledTimes(1);
    });
  });

  describe('zIndex', () => {
    /** Lets a tooltip clear a host layer above the stylesheet's default (150). */
    test('applies the zIndex prop to the tooltip popup', async () => {
      render(
        <TooltipAnchor description="Layered" zIndex={250} aria-label="Layered" tabIndex={0}>
          <span>icon</span>
        </TooltipAnchor>,
      );

      const anchor = screen.getByLabelText('Layered');
      fireEvent.mouseEnter(anchor);
      fireEvent.mouseMove(anchor);

      const tooltip = await screen.findByRole('tooltip', undefined, { timeout: 3000 });
      expect(tooltip).toHaveStyle({ zIndex: '250' });
    });
  });

  describe('role="button" keyboard activation', () => {
    /** Renders a non-native element, so Enter and Space must both be handled (WCAG 2.1.1). */
    const renderButtonAnchor = (onClick: jest.Mock) => {
      render(
        <TooltipAnchor
          role="button"
          tabIndex={0}
          description="Do the thing"
          aria-label="Do the thing"
          onClick={onClick}
        >
          <span>icon</span>
        </TooltipAnchor>,
      );
      return screen.getByLabelText('Do the thing');
    };

    test('activates on Enter', () => {
      const onClick = jest.fn();
      const anchor = renderButtonAnchor(onClick);

      fireEvent.keyDown(anchor, { key: 'Enter' });

      expect(onClick).toHaveBeenCalledTimes(1);
    });

    test('activates on Space', () => {
      const onClick = jest.fn();
      const anchor = renderButtonAnchor(onClick);

      fireEvent.keyDown(anchor, { key: ' ' });

      expect(onClick).toHaveBeenCalledTimes(1);
    });

    test('ignores repeated Space keydowns from a held key', () => {
      const onClick = jest.fn();
      const anchor = renderButtonAnchor(onClick);

      fireEvent.keyDown(anchor, { key: ' ' });
      fireEvent.keyDown(anchor, { key: ' ', repeat: true });
      fireEvent.keyDown(anchor, { key: ' ', repeat: true });

      expect(onClick).toHaveBeenCalledTimes(1);
    });

    test('ignores repeated Enter keydowns from a held key', () => {
      const onClick = jest.fn();
      const anchor = renderButtonAnchor(onClick);

      fireEvent.keyDown(anchor, { key: 'Enter' });
      fireEvent.keyDown(anchor, { key: 'Enter', repeat: true });

      expect(onClick).toHaveBeenCalledTimes(1);
    });

    test('prevents default on Space so the page does not scroll', () => {
      const onClick = jest.fn();
      const anchor = renderButtonAnchor(onClick);

      const notCancelled = fireEvent.keyDown(anchor, { key: ' ', cancelable: true });

      expect(notCancelled).toBe(false);
    });

    test('still prevents default on repeated Space keydowns', () => {
      const onClick = jest.fn();
      const anchor = renderButtonAnchor(onClick);

      fireEvent.keyDown(anchor, { key: ' ' });
      const notCancelled = fireEvent.keyDown(anchor, {
        key: ' ',
        repeat: true,
        cancelable: true,
      });

      expect(notCancelled).toBe(false);
      expect(onClick).toHaveBeenCalledTimes(1);
    });

    test('ignores unrelated keys', () => {
      const onClick = jest.fn();
      const anchor = renderButtonAnchor(onClick);

      fireEvent.keyDown(anchor, { key: 'a' });
      fireEvent.keyDown(anchor, { key: 'Escape' });

      expect(onClick).not.toHaveBeenCalled();
    });

    test('does not synthesize activation without role="button"', () => {
      const onClick = jest.fn();
      render(
        <TooltipAnchor description="Plain" aria-label="Plain" onClick={onClick}>
          <span>icon</span>
        </TooltipAnchor>,
      );

      fireEvent.keyDown(screen.getByLabelText('Plain'), { key: 'Enter' });
      fireEvent.keyDown(screen.getByLabelText('Plain'), { key: ' ' });

      expect(onClick).not.toHaveBeenCalled();
    });

    test('defaults tabIndex to 0 when role is button', () => {
      render(
        <TooltipAnchor role="button" description="Focusable" aria-label="Focusable">
          <span>icon</span>
        </TooltipAnchor>,
      );

      expect(screen.getByLabelText('Focusable')).toHaveAttribute('tabindex', '0');
    });

    test('preserves an explicit tabIndex for role-button anchors', () => {
      render(
        <TooltipAnchor role="button" tabIndex={-1} description="Deferred" aria-label="Deferred">
          <span>icon</span>
        </TooltipAnchor>,
      );

      expect(screen.getByLabelText('Deferred')).toHaveAttribute('tabindex', '-1');
    });
  });

  describe('consumer onKeyDown', () => {
    test('is invoked rather than silently overridden', () => {
      const onKeyDown = jest.fn();
      render(
        <TooltipAnchor
          role="button"
          tabIndex={0}
          description="Chained"
          aria-label="Chained"
          onKeyDown={onKeyDown}
        >
          <span>icon</span>
        </TooltipAnchor>,
      );

      fireEvent.keyDown(screen.getByLabelText('Chained'), { key: 'Enter' });

      expect(onKeyDown).toHaveBeenCalledTimes(1);
    });

    test('can suppress the built-in activation via preventDefault', () => {
      const onClick = jest.fn();
      render(
        <TooltipAnchor
          role="button"
          tabIndex={0}
          description="Suppressed"
          aria-label="Suppressed"
          onClick={onClick}
          onKeyDown={(event) => event.preventDefault()}
        >
          <span>icon</span>
        </TooltipAnchor>,
      );

      fireEvent.keyDown(screen.getByLabelText('Suppressed'), { key: 'Enter' });

      expect(onClick).not.toHaveBeenCalled();
    });
  });
  /** A tap's emulated mouse events read as a hover with no end: the rail's label stayed on screen
   *  over the next page, and a drawer sliding shut left it pinned to the screen's edge. */
  describe('touch and anchors that leave', () => {
    const touch = (el: HTMLElement) => {
      const down = createEvent.pointerDown(el);
      Object.defineProperty(down, 'pointerType', { value: 'touch' });
      fireEvent(el, down);
    };
    const hover = (el: HTMLElement) => {
      fireEvent.mouseEnter(el);
      fireEvent.mouseMove(el);
    };

    test('the mouse events a tap emulates do not open it', async () => {
      render(
        <TooltipAnchor description="Tapped" aria-label="Tapped">
          <span>icon</span>
        </TooltipAnchor>,
      );
      const anchor = screen.getByLabelText('Tapped');
      touch(anchor);
      hover(anchor);
      fireEvent.click(anchor);
      await new Promise((r) => setTimeout(r, 1200));
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    });

    test('a tap closes an open one and still reaches the onClick', async () => {
      const onClick = jest.fn();
      render(
        <TooltipAnchor description="Open" aria-label="Open" onClick={onClick}>
          <span>icon</span>
        </TooltipAnchor>,
      );
      const anchor = screen.getByLabelText('Open');
      hover(anchor);
      await screen.findByRole('tooltip', undefined, { timeout: 3000 });
      touch(anchor);
      fireEvent.click(anchor);
      expect(onClick).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
    });

    test('closes when most of its anchor leaves the screen', async () => {
      const seen: IntersectionObserverCallback[] = [];
      const original = window.IntersectionObserver;
      window.IntersectionObserver = jest.fn((cb: IntersectionObserverCallback) => {
        seen.push(cb);
        return { observe: jest.fn(), disconnect: jest.fn(), unobserve: jest.fn() };
      }) as unknown as typeof IntersectionObserver;
      try {
        render(
          <TooltipAnchor description="Leaves" aria-label="Leaves">
            <span>icon</span>
          </TooltipAnchor>,
        );
        hover(screen.getByLabelText('Leaves'));
        await screen.findByRole('tooltip', undefined, { timeout: 3000 });
        expect(seen.length).toBeGreaterThan(0);
        act(() => {
          seen[seen.length - 1](
            [{ isIntersecting: true, intersectionRatio: 0.1 } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          );
        });
        await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
      } finally {
        window.IntersectionObserver = original;
      }
    });
  });
});
