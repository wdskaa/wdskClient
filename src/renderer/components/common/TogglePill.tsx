import React from 'react'

interface TogglePillProps {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
}

export const TogglePill: React.FC<TogglePillProps> = ({ checked, onChange, disabled }) => {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative w-11 h-6 rounded-full transition-colors duration-250 shrink-0 cursor-pointer disabled:opacity-40 ${
        checked ? 'accent-bg' : 'bg-white/15'
      }`}
    >
      <span
        className={`absolute top-[3px] left-[3px] w-[18px] h-[18px] rounded-full bg-white shadow transition-transform duration-200 ${
          checked ? 'translate-x-5' : 'translate-x-0'
        }`}
      />
    </button>
  )
}
