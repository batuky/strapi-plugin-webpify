// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { ThemeProvider } from 'styled-components';
import { describe, expect, it } from 'vitest';
import { PluginIcon } from '../../admin/src/components/PluginIcon';

describe('PluginIcon (Strapi v5)', () => {
  it('resolves Strapi design-system fill tokens (e.g. neutral500) via ThemeContext in light and dark themes', () => {
    const light = render(
      <ThemeProvider theme={{ colors: { neutral500: '#8e8ea9' } }}>
        <PluginIcon width="20" height="20" fill="neutral500" />
      </ThemeProvider>,
    );
    const lightSvg = light.container.querySelector('svg')!;
    expect(lightSvg.getAttribute('fill')).toBe('#8e8ea9');
    expect(lightSvg.getAttribute('width')).toBe('20');
    expect(lightSvg.getAttribute('height')).toBe('20');

    const dark = render(
      <ThemeProvider theme={{ colors: { neutral500: '#a5a5ba' } }}>
        <PluginIcon width="20" height="20" fill="neutral500" />
      </ThemeProvider>,
    );
    const darkSvg = dark.container.querySelector('svg')!;
    expect(darkSvg.getAttribute('fill')).toBe('#a5a5ba');

    // Paths must not hardcode fill so NavLink :hover / .active `svg path { fill }` rules take effect.
    const paths = Array.from(darkSvg.querySelectorAll('path'));
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      expect(path.getAttribute('fill')).toBeNull();
    }
  });

  it('falls back to currentColor when a theme token is passed without a ThemeProvider', () => {
    const { container } = render(<PluginIcon width="20" height="20" fill="neutral500" />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('fill')).toBe('currentColor');
  });

  it('defaults to currentColor and preserves explicit CSS colors', () => {
    const defaultRender = render(<PluginIcon />);
    expect(defaultRender.container.querySelector('svg')!.getAttribute('fill')).toBe('currentColor');

    const explicitRender = render(<PluginIcon fill="#4945ff" />);
    expect(explicitRender.container.querySelector('svg')!.getAttribute('fill')).toBe('#4945ff');
  });
});
