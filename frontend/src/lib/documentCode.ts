import { useEffect } from 'react'
import { useOutletContext } from 'react-router-dom'

export function useDocumentCode(code?: string) {
  const context = useOutletContext<{ setDocumentCode: (code: string) => void }>()
  useEffect(() => {
    context?.setDocumentCode(code || '')
    return () => context?.setDocumentCode('')
  }, [code, context?.setDocumentCode])
}
