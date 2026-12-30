import type { Metadata } from 'next'
import { ThemeProvider } from '@/components/theme-provider'
import { Toaster } from 'sonner'
import './globals.css'
export const metadata: Metadata = {
  title:{default:'Ungozu R & D Researcher Development Programme',template:'%s | Ungozu R & D'},
  description:'Configurable early-career researcher mentoring, capacity building and career development programmes.',
  metadataBase:new URL(process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3010'),
  icons:{icon:'/icon.png',shortcut:'/favicon.ico',apple:'/apple-icon.png'},
  robots:{index:true,follow:true},
}
export default function RootLayout({children}:{children:React.ReactNode}){
 return <html lang="en" suppressHydrationWarning><body className="font-sans antialiased"><ThemeProvider attribute="class" defaultTheme="system" enableSystem>{children}<Toaster richColors position="top-right"/></ThemeProvider></body></html>
}
