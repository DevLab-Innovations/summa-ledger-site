import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Summa Ledger',
  description: 'Local-first expense tracking with encrypted accountant share links.',
  metadataBase: new URL(process.env.NEXT_PUBLIC_BASE_URL ?? 'https://summaledgerapp.com'),
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased text-gray-900 bg-gray-50">{children}</body>
    </html>
  );
}
