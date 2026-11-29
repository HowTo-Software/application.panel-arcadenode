import { Link } from 'react-router-dom'

import { useI18n } from '@/i18n'
export default function NotFound() {
  const { t } = useI18n()
  return (
    <div className="min-h-screen flex items-center justify-center bg-panel-dark">
      <div className="text-center px-6">
        <h1 className="text-7xl font-bold text-primary-500 mb-4">404</h1>
        <h2 className="text-2xl font-semibold text-white mb-2">{t('Page Not Found')}</h2>
        <p className="text-gray-400 mb-8 max-w-md">{t('The page you\'re looking for doesn\'t exist or has been moved.')}</p>
        <Link
          to="/"
          className="inline-flex items-center gap-2 px-6 py-3 bg-primary-600 hover:bg-primary-700 text-white font-medium rounded-lg transition-colors"
        >
          <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
            <path fillRule="evenodd" d="M9.707 14.707a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414l4-4a1 1 0 011.414 1.414L7.414 9H15a1 1 0 110 2H7.414l2.293 2.293a1 1 0 010 1.414z" clipRule="evenodd" />
          </svg>{t('Back to Dashboard')}</Link>
      </div>
    </div>
  )
}
