import './globals.css';
import { AuthProvider } from '@/lib/auth-context';
import { CommandShell } from '@/components/layout/CommandShell';

export const metadata = {
  title: 'PowerAI — Software Engineering & Lifecycle Intelligence',
  description: 'Unified AI Software Engineering & Lifecycle Intelligence Command Center',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-canvas text-slate-200 antialiased">
        <AuthProvider>
          <CommandShell>{children}</CommandShell>
        </AuthProvider>
      </body>
    </html>
  );
}
