import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        dynamics: {
          blue: '#0078D4',
          blueHover: '#106EBE',
          blueDark: '#005A9E',
          blueLight: '#DEECF9',
          canvas: '#FAF9F8',
          surface: '#FFFFFF',
          rail: '#F3F2F1',
          border: '#EDEBE9',
          borderStrong: '#D2D0CE',
          text: '#323130',
          textMuted: '#605E5C',
          success: '#107C10',
          successBg: '#DFF6DD',
          warning: '#D83B01',
          warningBg: '#FED9CC',
          danger: '#A4262C',
          dangerBg: '#FDE7E9'
        }
      },
      fontFamily: {
        sans: ['"Segoe UI"', 'Inter', 'system-ui', '-apple-system', 'sans-serif']
      },
      borderRadius: {
        dynamics: '2px',
        dynamicsMd: '4px'
      }
    }
  },
  plugins: []
};

export default config;
