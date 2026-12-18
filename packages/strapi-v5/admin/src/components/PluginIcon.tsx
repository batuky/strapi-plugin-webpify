import { useContext, type SVGProps } from 'react';
import { ThemeContext } from 'styled-components';

const THEME_TOKEN_RE = /^[a-z]+\d+$/i;

export const PluginIcon = ({ fill = 'currentColor', ...props }: SVGProps<SVGSVGElement> = {}) => {
  const theme = useContext(ThemeContext) as { colors?: Record<string, string> } | undefined;
  const colors = theme?.colors;
  const resolvedFill =
    fill && colors && fill in colors
      ? colors[fill]
      : fill && THEME_TOKEN_RE.test(fill)
        ? 'currentColor'
        : fill;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      aria-hidden="true"
      {...props}
      fill={resolvedFill}
    >
      <path d="M12 2.2A9.8 9.8 0 0 0 2.5 9.5l1.9.5A7.8 7.8 0 0 1 19 8.6l-1.4.8 3.6 1.8.8-4-1.3.7A9.8 9.8 0 0 0 12 2.2Z" />
      <path d="M12 21.8a9.8 9.8 0 0 0 9.5-7.3l-1.9-.5A7.8 7.8 0 0 1 5 15.4l1.4-.8-3.6-1.8-.8 4 1.3-.7a9.8 9.8 0 0 0 8.7 5.7Z" />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M8.8 8.4h6.4c.8 0 1.4.6 1.4 1.4v4.4c0 .8-.6 1.4-1.4 1.4H8.8c-.8 0-1.4-.6-1.4-1.4V9.8c0-.8.6-1.4 1.4-1.4Zm5.4 2.8a.9.9 0 1 0 0-1.8.9.9 0 0 0 0 1.8Zm-5.4 3.1 2.2-2.7 1.4 1.5 1.1-1.2 1.7 2.4H8.8Z"
      />
    </svg>
  );
};
