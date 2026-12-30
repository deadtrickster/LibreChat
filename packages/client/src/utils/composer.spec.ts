import {
  composerControlClasses,
  composerPlacementTransition,
  composerSubmitClasses,
  composerSurfaceClasses,
} from './composer';

describe('composerSurfaceClasses', () => {
  it('draws the composer surface from semantic roles', () => {
    const classes = composerSurfaceClasses();

    expect(classes).toContain('border-border-light');
    expect(classes).toContain('bg-surface-composer');
    expect(classes).toContain('text-text-primary');
  });

  /* A viewport resize reflows the composer. `transition-all` puts its position and size in the
     animated set, so the one relayout arrives as the band easing into place — seven shifts where
     there should be none. Only elevation, edge and accent are meant to move. */
  it('animates elevation and colour, never its own geometry', () => {
    const classes = composerSurfaceClasses();

    expect(classes).not.toContain('transition-all');
    expect(classes).toContain(
      'transition-[box-shadow,border-color,background-color,border-radius]',
    );
    expect(classes).toContain('duration-200');
  });
});

describe('composerPlacementTransition', () => {
  /* The clearance and the reading width move at the breakpoints in CSS, with no render behind
     them: easing them carried the composer across the screen after every viewport resize. The
     slide belongs to the app moving the composer, which is the only thing that asks for it. */
  it('eases the band only when the app moves the composer', () => {
    expect(composerPlacementTransition(false)).toBe('');
    const classes = composerPlacementTransition(true);
    expect(classes).toContain('transition-[max-width,margin-bottom]');
    expect(classes).toContain('duration-300');
    expect(classes).toContain('motion-reduce:transition-none');
  });
});

describe('composerSubmitClasses', () => {
  it('owns the send/stop geometry from the shared tokens', () => {
    const classes = composerSubmitClasses();

    expect(classes).toContain('size-theme-control');
    expect(classes).toContain('rounded-theme-composer-action');
    expect(classes).toContain('p-theme-compact');
  });

  it('floors the tap target wherever touch is reachable, and centers the icon', () => {
    const classes = composerSubmitClasses();

    expect(classes).toContain('touch:size-theme-control-touch');
    expect(classes).toContain('items-center');
    expect(classes).toContain('justify-center');
  });

  it('draws its fill and disabled state from semantic roles', () => {
    const classes = composerSubmitClasses();

    expect(classes).toContain('bg-surface-inverted');
    expect(classes).toContain('text-text-inverted');
    expect(classes).not.toContain('bg-text-primary');
    expect(classes).toContain('disabled:text-text-secondary');
    expect(classes).not.toMatch(/#[0-9a-f]{3,6}|rgb\(|hsl\(/i);
  });
});

describe('composerControlClasses', () => {
  it('owns the geometry every labeled composer control shares', () => {
    const classes = composerControlClasses();

    expect(classes).toContain('h-theme-control');
    expect(classes).toContain('rounded-theme-control-round');
    expect(classes).toContain('gap-theme-control-gap');
  });

  it('draws its border and fills from semantic roles', () => {
    const classes = composerControlClasses();

    expect(classes).toContain('border-border-medium');
    expect(classes).toContain('text-text-primary');
    expect(classes).toContain('hover:bg-surface-hover');
    expect(classes).not.toMatch(/#[0-9a-f]{3,6}|rgb\(|hsl\(/i);
  });
});
