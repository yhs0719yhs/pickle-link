/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/renderer/index.html', './src/renderer/overlay.html', './src/renderer/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          950: '#08090d',
          900: '#0b0d13',
          850: '#0f1219',
          800: '#141821',
          700: '#1c2130',
          600: '#2a3042',
        },
        mint: {
          300: '#7ff0c8',
          400: '#3ee0a5',
          500: '#16c98b',
        },
        lime: {
          300: '#e6ff6b',
        },
      },
      fontFamily: {
        sans: [
          'Pretendard',
          '-apple-system',
          'BlinkMacSystemFont',
          'Segoe UI',
          'Malgun Gothic',
          'Apple SD Gothic Neo',
          'Noto Sans KR',
          'sans-serif',
        ],
        mono: ['JetBrains Mono', 'Consolas', 'D2Coding', 'monospace'],
      },
      boxShadow: {
        glow: '0 0 0 1px rgba(62,224,165,0.25), 0 12px 40px -12px rgba(62,224,165,0.35)',
      },
      keyframes: {
        pulseSoft: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.45' },
        },
        pingSlow: {
          '0%': { transform: 'scale(0.86)', opacity: '0.55' },
          '70%': { transform: 'scale(1.22)', opacity: '0' },
          '100%': { transform: 'scale(1.22)', opacity: '0' },
        },
      },
      animation: {
        pulseSoft: 'pulseSoft 1.8s ease-in-out infinite',
        'ping-slow': 'pingSlow 3.2s cubic-bezier(0, 0, 0.2, 1) infinite',
        'ping-slower': 'pingSlow 3.2s cubic-bezier(0, 0, 0.2, 1) infinite',
      },
    },
  },
  plugins: [],
};
