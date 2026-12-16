import React, { useEffect, useRef } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Compass,
  Cpu,
  Image as ImageIcon,
  Keyboard,
  LayoutDashboard,
  Sparkles,
  Wand2
} from 'lucide-react'
import appIconUrl from '../../../assets/app-icon.png'

const FEATURE_CARDS: Array<{
  icon: React.ReactNode
  title: string
  desc: string
}> = [
  {
    icon: <Cpu className="w-4 h-4" />,
    title: 'Встроенные ядра sing-box и Xray',
    desc: 'Работает автономно без сторонних клиентов: подписки, JSON-конфиги, VLESS/Hysteria2 и авто-переключение при сбое.'
  },
  {
    icon: <Compass className="w-4 h-4" />,
    title: 'Умная маршрутизация и Zapret',
    desc: 'Режимы Гибрид (PAC), Прокси и Весь ПК (TUN) без конфликтов с Discord и YouTube + живой инспектор соединений.'
  },
  {
    icon: <LayoutDashboard className="w-4 h-4" />,
    title: 'Полная кастомизация интерфейса',
    desc: '3 готовые раскладки, перемещение элементов колёсиком мыши, дабл-клик по любому блоку, масштаб и форма кнопки.'
  },
  {
    icon: <ImageIcon className="w-4 h-4" />,
    title: 'Живые обои и Ambilight',
    desc: 'Поддержка фото, GIF и видео на фон, автосинхронизация цвета интерфейса и двойные обои под OFF / ON.'
  },
  {
    icon: <Keyboard className="w-4 h-4" />,
    title: 'Фирменный трей и хоткеи',
    desc: 'Управление VPN, серверами, Zapret и импортом из буфера прямо из трея или глобальными горячими клавишами.'
  }
]

/* -------------------- Screen 1: Hero Welcome -------------------- */
export const WelcomeHeroStep: React.FC<{ onStart: () => void }> = ({ onStart }) => {
  return (
    <div className="flex flex-col items-center justify-center text-center max-w-lg mx-auto py-6">
      <div className="relative mb-7 wdsk-ob-hero-float">
        <div
          aria-hidden="true"
          className="absolute -inset-6 rounded-[36px] blur-2xl opacity-65"
          style={{
            background: 'radial-gradient(circle, rgba(124,92,255,0.7) 0%, rgba(56,189,248,0.42) 60%, transparent 100%)'
          }}
        />
        <img
          src={appIconUrl}
          alt="wdskClient"
          className="relative w-24 h-24 rounded-[26px] border border-white/20 shadow-2xl select-none"
        />
      </div>

      <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.06] border border-white/12 text-[11px] font-medium text-indigo-200 mb-4">
        <Sparkles className="w-3 h-3 text-sky-300" />
        Добро пожаловать
      </div>

      <h1
        className="text-4xl sm:text-5xl font-extrabold tracking-tight bg-clip-text text-transparent select-none"
        style={{
          backgroundImage: 'linear-gradient(135deg, #ffffff 0%, #c4b5fd 46%, #38bdf8 100%)'
        }}
      >
        wdskClient
      </h1>

      <p className="mt-3 text-sm text-slate-300/90 leading-relaxed max-w-md">
        Ваш персональный центр управления VPN, раздельной маршрутизацией с Zapret и настраиваемым интерфейсом.
      </p>

      <div className="mt-9">
        <button
          type="button"
          onClick={onStart}
          className="wdsk-ob-primary-btn px-9 py-3.5 rounded-2xl text-sm font-bold text-white cursor-pointer inline-flex items-center gap-2.5"
        >
          Начать
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  )
}

/* -------------------- Screen 2: Quick Setup Choice -------------------- */
export const AskSetupStep: React.FC<{
  onBack: () => void
  onChooseYes: () => void
  onChooseNo: () => void
}> = ({ onBack, onChooseYes, onChooseNo }) => {
  return (
    <div className="w-full max-w-xl mx-auto">
      <div className="wdsk-ob-card rounded-3xl p-7 text-center">
        <div className="w-12 h-12 rounded-2xl mx-auto mb-4 flex items-center justify-center bg-gradient-to-br from-[#7c5cff]/25 to-[#38bdf8]/25 border border-[#7c5cff]/40">
          <Wand2 className="w-5 h-5 text-indigo-200" />
        </div>

        <h2 className="text-2xl font-bold text-white">Хотите провести быструю настройку?</h2>
        <p className="mt-2.5 text-xs sm:text-sm text-slate-300 leading-relaxed max-w-md mx-auto">
          Это займёт меньше минуты: кратко покажем возможности, проверим встроенные ядра, выберем
          раскладку, стиль анимаций и обои под вас.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-7">
          <button
            type="button"
            onClick={onChooseYes}
            className="wdsk-ob-primary-btn p-4 rounded-2xl text-left cursor-pointer group"
          >
            <div className="flex items-center justify-between text-white font-bold text-sm">
              <span>Да, настроить</span>
              <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
            </div>
            <p className="mt-1 text-[11px] text-white/80 leading-snug">
              Обзор фич, мастер ядер, раскладка, анимации и обои
            </p>
          </button>

          <button
            type="button"
            onClick={onChooseNo}
            className="p-4 rounded-2xl text-left bg-white/[0.04] hover:bg-white/[0.09] border border-white/12 hover:border-white/25 transition cursor-pointer"
          >
            <div className="text-white font-semibold text-sm">Нет, сразу в клиент</div>
            <p className="mt-1 text-[11px] text-slate-400 leading-snug">
              Ничего не менять — открыть клиент с текущими настройками
            </p>
          </button>
        </div>

        <div className="mt-6 flex justify-center">
          <button
            type="button"
            onClick={onBack}
            className="px-3 py-1.5 rounded-xl text-xs text-slate-400 hover:text-white hover:bg-white/6 transition cursor-pointer inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Назад
          </button>
        </div>
      </div>
    </div>
  )
}

/* -------------------- Screen 3: Feature Overview -------------------- */
export const OverviewStep: React.FC<{
  onBack: () => void
  onNext: () => void
}> = ({ onBack, onNext }) => {
  return (
    <div className="w-full max-w-3xl mx-auto">
      <div className="wdsk-ob-card rounded-3xl p-6 sm:p-7">
        <div className="text-center mb-5">
          <span className="text-[11px] font-semibold uppercase tracking-widest text-sky-300/90">
            Краткий обзор
          </span>
          <h2 className="text-xl sm:text-2xl font-bold text-white mt-1">
            Главные возможности wdskClient
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Всё необходимое для стабильного VPN, игр и полной настройки внешнего вида
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-6 gap-3">
          {FEATURE_CARDS.map((card, idx) => (
            <div
              key={card.title}
              className={`${
                idx < 2 ? 'sm:col-span-3' : 'sm:col-span-2'
              } p-3.5 rounded-2xl bg-white/[0.035] border border-white/10 hover:border-[#7c5cff]/40 transition`}
            >
              <div className="w-8 h-8 rounded-xl mb-2.5 flex items-center justify-center bg-gradient-to-br from-[#7c5cff]/25 to-[#38bdf8]/20 border border-[#7c5cff]/30 text-indigo-200">
                {card.icon}
              </div>
              <div className="text-xs font-bold text-white leading-snug">{card.title}</div>
              <p className="mt-1 text-[11px] text-slate-400 leading-relaxed">{card.desc}</p>
            </div>
          ))}
        </div>

        <div className="mt-6 pt-4 border-t border-white/10 flex items-center justify-between">
          <button
            type="button"
            onClick={onBack}
            className="px-4 py-2 rounded-xl text-xs bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-slate-200 cursor-pointer inline-flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Назад
          </button>
          <button
            type="button"
            onClick={onNext}
            className="wdsk-ob-primary-btn px-5 py-2 rounded-xl text-xs font-bold text-white cursor-pointer inline-flex items-center gap-1.5"
          >
            К мастеру настройки <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  )
}

/* -------------------- Screen 8: Farewell / Enjoy! -------------------- */
export const FarewellStep: React.FC<{
  configured: boolean
  onFinish: () => void
}> = ({ configured, onFinish }) => {
  const completedRef = useRef(false)
  const onFinishRef = useRef(onFinish)
  onFinishRef.current = onFinish

  const triggerFinish = (): void => {
    if (completedRef.current) return
    completedRef.current = true
    onFinishRef.current()
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (completedRef.current) return
      completedRef.current = true
      onFinishRef.current()
    }, 2200)
    return () => window.clearTimeout(timer)
  }, [])

  return (
    <div className="flex flex-col items-center justify-center text-center max-w-md mx-auto py-6">
      <div className="relative mb-6">
        <div
          aria-hidden="true"
          className="absolute -inset-5 rounded-full blur-2xl opacity-70"
          style={{
            background: 'radial-gradient(circle, rgba(124,92,255,0.75) 0%, rgba(56,189,248,0.5) 65%, transparent 100%)'
          }}
        />
        <div
          aria-hidden="true"
          className="absolute -inset-2 rounded-full border-2 border-[#7c5cff]/60 wdsk-connect-burst pointer-events-none"
        />
        <div className="relative w-20 h-20 rounded-full bg-gradient-to-br from-[#7c5cff] via-[#5b7cfa] to-[#38bdf8] flex items-center justify-center shadow-2xl border border-white/25">
          <Check className="w-10 h-10 text-white stroke-[2.75]" />
        </div>
      </div>

      <h2
        className="text-3xl font-extrabold tracking-tight bg-clip-text text-transparent"
        style={{
          backgroundImage: 'linear-gradient(135deg, #ffffff 0%, #c4b5fd 52%, #38bdf8 100%)'
        }}
      >
        Приятного пользования!
      </h2>

      <p className="mt-2.5 text-xs sm:text-sm text-slate-300 leading-relaxed">
        {configured
          ? 'Выбранные настройки уже применены. Вы всегда можете изменить всё в «Настройках» или двойным кликом по любому элементу.'
          : 'wdskClient готов к работе. Запустить мастер быстрой настройки можно в любой момент в разделе «Настройки».'}
      </p>

      <div className="w-52 h-1 rounded-full bg-white/10 overflow-hidden mt-6">
        <div
          className="h-full rounded-full wdsk-ob-progress-bar"
          style={{
            background: 'linear-gradient(90deg, #7c5cff 0%, #5b7cfa 50%, #38bdf8 100%)'
          }}
        />
      </div>

      <button
        type="button"
        onClick={triggerFinish}
        className="mt-6 px-6 py-2.5 rounded-xl text-xs font-semibold bg-white/[0.08] hover:bg-white/[0.14] border border-white/15 text-white transition cursor-pointer inline-flex items-center gap-1.5"
      >
        Открыть wdskClient <ArrowRight className="w-3.5 h-3.5" />
      </button>
    </div>
  )
}
