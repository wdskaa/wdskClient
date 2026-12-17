import React from 'react'

interface Props {
  code: string
  className?: string
}

export const CountryFlagSvg: React.FC<Props> = ({ code, className = 'w-7 h-5 rounded-sm shadow-sm shrink-0' }) => {
  const cc = (code || 'UN').toUpperCase()

  switch (cc) {
    case 'NL':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#21468B" />
          <rect width="3" height="1.333" fill="#FFF" />
          <rect width="3" height="0.666" fill="#AE1C28" />
        </svg>
      )
    case 'DE':
      return (
        <svg viewBox="0 0 5 3" className={className}>
          <rect width="5" height="3" fill="#FFCE00" />
          <rect width="5" height="2" fill="#DD0000" />
          <rect width="5" height="1" fill="#000" />
        </svg>
      )
    case 'PL':
      return (
        <svg viewBox="0 0 8 5" className={className}>
          <rect width="8" height="5" fill="#DC143C" />
          <rect width="8" height="2.5" fill="#FFF" />
        </svg>
      )
    case 'FI':
      return (
        <svg viewBox="0 0 18 11" className={className}>
          <rect width="18" height="11" fill="#FFF" />
          <rect x="5" width="3" height="11" fill="#003580" />
          <rect y="4" width="18" height="3" fill="#003580" />
        </svg>
      )
    case 'RU':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#D52B1E" />
          <rect width="3" height="1.333" fill="#0039A6" />
          <rect width="3" height="0.666" fill="#FFF" />
        </svg>
      )
    case 'FR':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#ED2939" />
          <rect width="2" height="2" fill="#FFF" />
          <rect width="1" height="2" fill="#002395" />
        </svg>
      )
    case 'SE':
      return (
        <svg viewBox="0 0 16 10" className={className}>
          <rect width="16" height="10" fill="#006AA7" />
          <rect x="5" width="2" height="10" fill="#FECC00" />
          <rect y="4" width="16" height="2" fill="#FECC00" />
        </svg>
      )
    case 'GB':
      return (
        <svg viewBox="0 0 60 30" className={className}>
          <rect width="60" height="30" fill="#012169" />
          <path d="M0,0 L60,30 M60,0 L0,30" stroke="#FFF" strokeWidth="6" />
          <path d="M0,0 L60,30 M60,0 L0,30" stroke="#C8102E" strokeWidth="3" />
          <path d="M30,0 V30 M0,15 H60" stroke="#FFF" strokeWidth="10" />
          <path d="M30,0 V30 M0,15 H60" stroke="#C8102E" strokeWidth="6" />
        </svg>
      )
    case 'US':
      return (
        <svg viewBox="0 0 19 10" className={className}>
          <rect width="19" height="10" fill="#B22234" />
          <path d="M0,1.54 H19 M0,3.08 H19 M0,4.62 H19 M0,6.15 H19 M0,7.69 H19 M0,9.23 H19" stroke="#FFF" strokeWidth="0.77" />
          <rect width="7.6" height="5.38" fill="#3C3B6E" />
        </svg>
      )
    case 'CH':
      return (
        <svg viewBox="0 0 32 32" className={className}>
          <rect width="32" height="32" fill="#D52B1E" />
          <rect x="13" y="6" width="6" height="20" fill="#FFF" />
          <rect x="6" y="13" width="20" height="6" fill="#FFF" />
        </svg>
      )
    case 'TR':
      return (
        <svg viewBox="0 0 30 20" className={className}>
          <rect width="30" height="20" fill="#E30A17" />
          <circle cx="11" cy="10" r="5" fill="#FFF" />
          <circle cx="12.5" cy="10" r="4" fill="#E30A17" />
          <circle cx="17" cy="10" r="1.5" fill="#FFF" />
        </svg>
      )
    case 'JP':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#FFF" />
          <circle cx="1.5" cy="1" r="0.6" fill="#BC002D" />
        </svg>
      )
    case 'CZ':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#D7141A" />
          <rect width="3" height="1" fill="#FFF" />
          <polygon points="0,0 1.5,1 0,2" fill="#11457E" />
        </svg>
      )
    case 'UA':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#FFD700" />
          <rect width="3" height="1" fill="#0057B7" />
        </svg>
      )
    case 'KZ':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#00AFCA" />
          <circle cx="1.5" cy="1" r="0.38" fill="#FEC50C" />
        </svg>
      )
    case 'AT':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#ED2939" />
          <rect y="0.666" width="3" height="0.666" fill="#FFF" />
        </svg>
      )
    case 'IT':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#CE2B37" />
          <rect width="2" height="2" fill="#FFF" />
          <rect width="1" height="2" fill="#009246" />
        </svg>
      )
    case 'ES':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#AA151B" />
          <rect y="0.5" width="3" height="1" fill="#F1BF00" />
        </svg>
      )
    case 'NO':
      return (
        <svg viewBox="0 0 22 16" className={className}>
          <rect width="22" height="16" fill="#BA0C2F" />
          <rect x="6" width="4" height="16" fill="#FFF" />
          <rect y="6" width="22" height="4" fill="#FFF" />
          <rect x="7" width="2" height="16" fill="#00205B" />
          <rect y="7" width="22" height="2" fill="#00205B" />
        </svg>
      )
    case 'CA':
      return (
        <svg viewBox="0 0 4 2" className={className}>
          <rect width="4" height="2" fill="#D80621" />
          <rect x="1" width="2" height="2" fill="#FFF" />
          <circle cx="2" cy="1" r="0.38" fill="#D80621" />
        </svg>
      )
    case 'SG':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#FFF" />
          <rect width="3" height="1" fill="#EF3340" />
          <circle cx="0.7" cy="0.5" r="0.28" fill="#FFF" />
          <circle cx="0.82" cy="0.5" r="0.24" fill="#EF3340" />
        </svg>
      )
    case 'HK':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#DE2910" />
          <circle cx="1.5" cy="1" r="0.4" fill="#FFF" />
        </svg>
      )
    case 'KR':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#FFF" />
          <circle cx="1.5" cy="1" r="0.45" fill="#CD2E3A" />
          <path d="M1.05 1 A0.45 0.45 0 0 0 1.95 1 Z" fill="#0047A0" />
        </svg>
      )
    case 'AE':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#000" />
          <rect width="3" height="1.333" fill="#FFF" />
          <rect width="3" height="0.666" fill="#00732F" />
          <rect width="0.75" height="2" fill="#FF0000" />
        </svg>
      )
    case 'EE':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#FFF" />
          <rect width="3" height="1.333" fill="#000" />
          <rect width="3" height="0.666" fill="#0072CE" />
        </svg>
      )
    case 'LV':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#9E3039" />
          <rect y="0.8" width="3" height="0.4" fill="#FFF" />
        </svg>
      )
    case 'LT':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#C1272D" />
          <rect width="3" height="1.333" fill="#006A44" />
          <rect width="3" height="0.666" fill="#FDB913" />
        </svg>
      )
    case 'BE':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#ED2939" />
          <rect width="2" height="2" fill="#FAE042" />
          <rect width="1" height="2" fill="#000" />
        </svg>
      )
    case 'DK':
      return (
        <svg viewBox="0 0 37 28" className={className}>
          <rect width="37" height="28" fill="#C60C30" />
          <rect x="12" width="4" height="28" fill="#FFF" />
          <rect y="12" width="37" height="4" fill="#FFF" />
        </svg>
      )
    case 'BG':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#D62612" />
          <rect width="3" height="1.333" fill="#00966E" />
          <rect width="3" height="0.666" fill="#FFF" />
        </svg>
      )
    case 'RO':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#CE1126" />
          <rect width="2" height="2" fill="#FCD116" />
          <rect width="1" height="2" fill="#002B7F" />
        </svg>
      )
    case 'IE':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#FF883E" />
          <rect width="2" height="2" fill="#FFF" />
          <rect width="1" height="2" fill="#169B62" />
        </svg>
      )
    case 'AU':
      return (
        <svg viewBox="0 0 3 2" className={className}>
          <rect width="3" height="2" fill="#012169" />
          <rect width="1.5" height="1" fill="#012169" />
          <path d="M0,0 L1.5,1 M1.5,0 L0,1" stroke="#FFF" strokeWidth="0.18" />
          <path d="M0.75,0 V1 M0,0.5 H1.5" stroke="#C8102E" strokeWidth="0.22" />
          <circle cx="2.25" cy="1.35" r="0.14" fill="#FFF" />
        </svg>
      )
    default:
      return (
        <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect width="24" height="24" rx="4" fill="rgba(255,255,255,0.08)" stroke="none" />
          <circle cx="12" cy="12" r="7" stroke="#94a3b8" />
          <path d="M5 12h14M12 5a10 10 0 0 1 0 14M12 5a10 10 0 0 0 0 14" stroke="#94a3b8" />
        </svg>
      )
  }
}
