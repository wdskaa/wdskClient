import React from 'react'

interface GlassCardProps {
  children: React.ReactNode
  className?: string
  onClick?: () => void
}

export const GlassCard: React.FC<GlassCardProps> = ({ children, className = '', onClick }) => {
  return (
    <div onClick={onClick} className={`wdsk-card rounded-2xl ${className}`}>
      {children}
    </div>
  )
}
