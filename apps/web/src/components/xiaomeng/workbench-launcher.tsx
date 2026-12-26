import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink } from 'lucide-react';
import styles from './workbench.module.css';

const WorkbenchWindow = React.lazy(() => import('./workbench-window'));

export function WorkbenchLauncher() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [corner, setCorner] = useState({ left: false, top: true });
  const drag = useRef<{ id: number; x: number; y: number; rect: DOMRect } | null>(null);
  const dragged = useRef(false);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [popup, setPopup] = useState<Window | null>(null);
  const [minimized, setMinimized] = useState(false);

  useEffect(() => () => host?.remove(), [host]);

  const expanded = !!host && !minimized;
  useEffect(() => {
    const avatar = trigger.current;
    if (expanded || popup || !avatar || typeof window.matchMedia !== 'function') return;
    const area = document.documentElement;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    const reset = () => {
      if (!avatar.hasAttribute('data-awake')) return;
      avatar.removeAttribute('data-awake');
      avatar.style.removeProperty('--look-x');
      avatar.style.removeProperty('--look-y');
      avatar.style.removeProperty('--proximity');
      window.removeEventListener('scroll', reset, true);
      window.removeEventListener('blur', reset);
    };

    const follow = (event: PointerEvent) => {
      if (drag.current || event.pointerType !== 'mouse' || reducedMotion.matches) return reset();
      // 始终以静止的外框为原点，避免小梦跟着鼠标移动时反复改变测距结果。
      const rect = avatar.getBoundingClientRect();
      const dx = event.clientX - rect.left - rect.width / 2;
      const dy = event.clientY - rect.top - rect.height / 2;
      const distance = Math.hypot(dx, dy);
      const radius = rect.width * 2.5;
      if (distance >= radius) return reset();

      const proximity = Math.min(1, (radius - distance) / (radius - rect.width / 2));
      const direction = proximity / Math.max(distance, rect.width / 2);
      avatar.style.setProperty('--look-x', (dx * direction).toFixed(3));
      avatar.style.setProperty('--look-y', (dy * direction).toFixed(3));
      avatar.style.setProperty('--proximity', proximity.toFixed(3));
      if (!avatar.hasAttribute('data-awake')) {
        avatar.setAttribute('data-awake', '');
        window.addEventListener('scroll', reset, true);
        window.addEventListener('blur', reset);
      }
    };

    const onMotionChange = () => {
      if (reducedMotion.matches) reset();
    };

    area.addEventListener('pointermove', follow);
    area.addEventListener('pointerleave', reset);
    area.addEventListener('pointercancel', reset);
    reducedMotion.addEventListener('change', onMotionChange);
    return () => {
      reset();
      area.removeEventListener('pointermove', follow);
      area.removeEventListener('pointerleave', reset);
      area.removeEventListener('pointercancel', reset);
      reducedMotion.removeEventListener('change', onMotionChange);
    };
  }, [expanded, popup]);

  const wasExpanded = useRef(false);
  React.useLayoutEffect(() => {
    if (wasExpanded.current && !expanded) trigger.current?.focus({ preventScroll: true });
    wasExpanded.current = expanded;
  }, [expanded]);

  const minimize = React.useCallback(() => setMinimized(true), []);

  function startDrag(event: React.PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || drag.current) return;
    // 避免左上角的站点图片触发浏览器原生拖拽，打断连续换角。
    event.preventDefault();
    const button = event.currentTarget;
    button.focus({ preventScroll: true });
    button.setPointerCapture(event.pointerId);
    dragged.current = false;
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      rect: button.getBoundingClientRect(),
    };
  }

  function moveDrag(event: React.PointerEvent<HTMLButtonElement>) {
    const start = drag.current;
    if (start?.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!dragged.current && Math.hypot(dx, dy) < 5) return;
    dragged.current = true;
    const { rect } = start;
    const x = Math.max(-rect.left, Math.min(dx, window.innerWidth - rect.right));
    const y = Math.max(-rect.top, Math.min(dy, window.innerHeight - rect.bottom));
    event.currentTarget.style.translate = `${x}px ${y}px`;
  }

  function finishDrag(event: React.PointerEvent<HTMLButtonElement>) {
    if (drag.current?.id !== event.pointerId) return;
    const button = event.currentTarget;
    if (dragged.current && event.type === 'pointerup') {
      const rect = button.getBoundingClientRect();
      setCorner({
        left: rect.left + rect.width / 2 < window.innerWidth / 2,
        top: rect.top + rect.height / 2 < window.innerHeight / 2,
      });
    }
    button.style.removeProperty('translate');
    drag.current = null;
  }

  function toggle(event: React.MouseEvent<HTMLButtonElement>) {
    // 拖动松手也会触发点击，键盘激活则始终允许。
    if (dragged.current && event.detail > 0) return;
    if (!host) {
      setHost(document.body.appendChild(document.createElement('div')));
      setMinimized(false);
    } else if (popup) {
      popup.focus();
    } else if (minimized) {
      setMinimized(false);
    } else {
      minimize();
    }
  }

  const label = !host
    ? '打开小梦'
    : minimized
      ? '恢复小梦'
      : popup
        ? '切换到小梦'
        : '收起小梦';

  return (
    <>
      <button
        type="button"
        ref={trigger}
        data-hint={`${label}，拖动或按方向键移到四角`}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={expanded}
        data-left={corner.left || undefined}
        data-top={corner.top || undefined}
        data-hidden={expanded && !popup || undefined}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onLostPointerCapture={finishDrag}
        onKeyDown={(event) => {
          switch (event.key) {
            case 'ArrowLeft': setCorner({ ...corner, left: true }); break;
            case 'ArrowRight': setCorner({ ...corner, left: false }); break;
            case 'ArrowUp': setCorner({ ...corner, top: true }); break;
            case 'ArrowDown': setCorner({ ...corner, top: false }); break;
            default: return;
          }
          event.preventDefault();
        }}
        onClick={toggle}
        onPointerEnter={() => void import('./workbench-window')}
        className={styles.launcher}
      >
        {popup ? (
          <ExternalLink size={22} />
        ) : (
          <span className={styles.avatar} aria-hidden="true">
            <img width={54} height={54} alt="" src="/images/xiaomeng.png" />
            <span className={styles.eyes} />
          </span>
        )}
        {minimized && <span className="absolute -bottom-1 left-1/2 h-[3px] w-5 -translate-x-1/2 rounded bg-primary" />}
      </button>
      {host &&
        createPortal(
          <React.Suspense fallback={null}>
            <WorkbenchWindow
              host={host}
              popup={popup}
              setPopup={setPopup}
              trigger={trigger}
              minimized={minimized}
              onMinimize={minimize}
              onClose={() => {
                setHost(null);
                setPopup(null);
                setMinimized(false);
              }}
            />
          </React.Suspense>,
          host,
        )}
    </>
  );
}
