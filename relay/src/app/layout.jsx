import './app.css';

export const metadata = { title: 'Nikao', icons: { icon: '/icon.svg' } };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
