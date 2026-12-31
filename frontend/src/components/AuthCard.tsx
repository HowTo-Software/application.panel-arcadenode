import type { ReactNode } from 'react'
import { ArcadeNodeIcon } from '@/components/ArcadeNodeIcon'
import { LanguageSwitcher } from '@/components/LanguageSwitcher'

/** The centred card of the screens used without a session. */
export function AuthCard({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-panel-darker px-4">
      <div className="fixed right-4 top-4"><LanguageSwitcher /></div>
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="flex justify-center mb-4">
            <div className="w-16 h-16 bg-gradient-to-br from-violet-500 to-fuchsia-500 rounded-2xl flex items-center justify-center shadow-lg shadow-violet-500/25">
              <ArcadeNodeIcon className="w-10 h-10 text-white" />
            </div>
          </div>
          <h1 className="text-2xl font-bold text-white">{title}</h1>
          <p className="text-gray-400 mt-2">{subtitle}</p>
        </div>
        <div className="bg-panel-card border border-panel-border rounded-xl p-6">{children}</div>
      </div>
    </div>
  )
}
