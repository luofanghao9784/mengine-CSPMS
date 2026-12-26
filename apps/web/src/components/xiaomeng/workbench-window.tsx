import { mountHints } from "@/components/ui/hints";
import React, { useLayoutEffect, useRef, useState } from 'react';
import { ExternalLink, Maximize2, Minimize2, Minus, X } from 'lucide-react';
import { ConfirmAction } from './confirm-action';
import { AiWorkbench } from './workbench';
import styles from './workbench.module.css';

interface Props {
  host: HTMLDivElement;
  popup: Window | null;
  setPopup: (popup: Window | null) => void;
  trigger: React.RefObject<HTMLButtonElement | null>;
  minimized: boolean;
  onMinimize: () => void;
  onClose: () => void;
}

function animateWorkbench(panel: HTMLElement, trigger: HTMLElement, onReturn?: () => void) {
  if (!panel.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const source = trigger.getBoundingClientRect();
  const rect = panel.getBoundingClientRect();
  const x = source.left + source.width / 2;
  const y = source.top + source.height / 2;
  const avatar = panel.querySelector<HTMLElement>('[data-workbench-avatar]');
  const target = avatar?.getBoundingClientRect();
  panel.style.transformOrigin = `${x - rect.left}px ${y - rect.top}px`;
  if (!avatar || !target?.width) return;
  const transition = panel.animate(
    [
      { opacity: 0, transform: 'scale(.13)' },
      { opacity: 1, transform: 'scale(.92)', offset: 0.66 },
      { opacity: 1, transform: 'scale(1)' },
    ],
    onReturn
      ? { duration: 300, direction: 'reverse', fill: 'forwards', easing: 'cubic-bezier(0.2,0.8,0.2,1)' }
      : { duration: 300, easing: 'cubic-bezier(0.2,0.8,0.2,1)' },
  );

  // 独立移动小梦，避免叠加窗口本身的缩放。
  const flight = document.createElement('div');
  flight.className = styles.flight ?? '';
  Object.assign(flight.style, {
    width: target.width + 'px',
    height: target.height + 'px',
    left: target.left + 'px',
    top: target.top + 'px',
  });
  document.body.appendChild(flight);
  const dx = x - target.left - target.width / 2;
  const dy = y - target.top - target.height / 2;
  const icon = trigger.firstElementChild?.getBoundingClientRect();
  const scale = (icon?.width || source.height) / target.width;
  const motion = flight.animate(
    [
      { transform: `translate(${dx}px,${dy}px) scale(${scale})` },
      {
        offset: 0.32,
        transform: `translate(${dx * 0.55}px,${dy * 0.77}px) rotate(-10deg) scale(${scale + (1 - scale) * 0.36})`,
      },
      { offset: 0.7, transform: `translate(${dx * 0.075}px,${dy * 0.21}px) rotate(5deg) scale(.95)` },
      { offset: 0.89, transform: 'translateY(3px) scale(1.018)' },
      { transform: 'none' },
    ],
    onReturn
      ? { duration: 300, direction: 'reverse', easing: 'cubic-bezier(0.2,0.8,0.2,1)', fill: 'forwards' }
      : { duration: 300, easing: 'cubic-bezier(0.2,0.8,0.2,1)' },
  );
  panel.dataset.flying = '';
  panel.inert = !!onReturn;
  function cleanup() {
    motion.onfinish = null;
    motion.cancel();
    transition.cancel();
    flight.remove();
    delete panel.dataset.flying;
    panel.inert = false;
  }
  motion.onfinish = onReturn ?? cleanup;
  return cleanup;
}

export default function WorkbenchWindow({
  host,
  popup,
  setPopup,
  trigger,
  minimized,
  onMinimize,
  onClose,
}: Props) {
  const panel = useRef<HTMLElement>(null);
  const [closing, setClosing] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [viewportWide, setViewportWide] = useState(window.innerWidth >= 960);
  // 默认是贴在头像所在角落的窄面板；展开后变成宽窗口，便于阅读长对话
  const [expanded, setExpanded] = useState(false);
  const wide = popup ? viewportWide : expanded && viewportWide;
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const position = useRef<{ x: number; y: number } | null>(null);
  const cancelAnimation = useRef<(() => void) | undefined>(undefined);

  function place(x: number, y: number) {
    const node = panel.current!;
    const left = Math.max(7, Math.min(window.innerWidth - node.offsetWidth - 7, x));
    const top = Math.max(7, Math.min(window.innerHeight - node.offsetHeight - 7, y));
    node.style.left = Math.round(left) + 'px';
    node.removeAttribute('data-xm-docked');
    node.style.top = Math.round(top) + 'px';
  }

  useLayoutEffect(() => {
    const node = panel.current!;
    if (minimized) return;
    const viewport = popup ?? window;
    function fit() {
      setViewportWide(viewport.innerWidth >= 960);
      if (popup) return;
      const preferred = position.current;
      const anchor = trigger.current?.dataset;
      place(
        preferred?.x ?? (anchor?.left ? 20 : window.innerWidth - node.offsetWidth - 20),
        preferred?.y ?? (anchor?.top ? 20 : window.innerHeight - node.offsetHeight - 20),
      );
      if (!preferred && !anchor?.top) {
        node.setAttribute('data-xm-docked', '');
        node.style.removeProperty('top');
      }
    }
    fit();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(node);
    viewport.addEventListener('resize', fit);
    return () => {
      observer?.disconnect();
      viewport.removeEventListener('resize', fit);
    };
  }, [popup, minimized, expanded, trigger]);

  useLayoutEffect(() => {
    if (minimized) return;
    if (trigger.current) {
      cancelAnimation.current = animateWorkbench(panel.current!, trigger.current);
    }
    panel.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
    return () => cancelAnimation.current?.();
  }, [trigger, minimized]);

  function returnToLauncher(finish: () => void) {
    const node = panel.current;
    if (!node || !trigger.current || popup) return finish();
    if (node.inert) return;
    cancelAnimation.current?.();
    cancelAnimation.current = animateWorkbench(node, trigger.current, finish);
    if (!cancelAnimation.current) finish();
  }

  useLayoutEffect(() => {
    if (!popup) return;
    const restore = () => {
      document.body.append(host);
      setPopup(null);
      onMinimize();
    };
    const syncTheme = () => {
      const root = document.documentElement;
      const target = popup.document.documentElement;
      target.dataset.lyMode = root.dataset.lyMode ?? 'light';
      target.classList.toggle('dark', root.classList.contains('dark'));
      for (const key of ['--ly-duration', '--ly-ease']) {
        target.style.setProperty(key, root.style.getPropertyValue(key));
      }
    };
    syncTheme();
    const unmountHints = mountHints(popup.document);
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, { attributeFilter: ['data-ly-mode'] });
    const close = () => popup.close();
    popup.addEventListener('pagehide', restore);
    window.addEventListener('pagehide', close);
    return () => {
      observer.disconnect();
      unmountHints();
      popup.removeEventListener('pagehide', restore);
      window.removeEventListener('pagehide', close);
      popup.close();
    };
  }, [popup, host, onMinimize, setPopup]);

  function detach() {
    cancelAnimation.current?.();
    if (popup) {
      document.body.append(host);
      setPopup(null);
      return;
    }
    const rect = panel.current!.getBoundingClientRect();
    const child = window.open(
      '',
      '_blank',
      `popup=yes,width=${Math.round(rect.width)},height=${Math.round(rect.height)},left=${Math.round(window.screenX + rect.x)},top=${Math.round(window.screenY + rect.y)}`,
    );
    setBlocked(!child);
    if (!child) return;
    child.document.title = '小梦';
    child.document.documentElement.lang = 'zh-CN';
    child.document.body.classList.add('ly-root');
    for (const style of document.querySelectorAll('style,link[rel="stylesheet"]')) {
      child.document.head.append(style.cloneNode(true));
    }
    // 保持同一个 React 挂载点，不重新初始化对话、表单和进行中的请求。
    child.document.body.append(host);
    setPopup(child);
    child.focus();
  }

  function move(x: number, y: number) {
    place(x, y);
    position.current = { x: panel.current!.offsetLeft, y: panel.current!.offsetTop };
  }

  const detachTitle = popup ? '返回页面浮窗' : '移到独立窗口';
  return (
      <section
        role="dialog"
        aria-modal="false"
        aria-label="小梦对话"
        ref={panel}
        className={styles.window}
        hidden={minimized}
        data-detached={!!popup}
        data-expanded={expanded || undefined}
        data-wide={wide || undefined}
        onKeyDown={(event) => {
          if (
            event.key !== 'Escape' ||
            event.defaultPrevented ||
            !event.currentTarget.contains(event.target as Node)
          )
            return;
          if (event.currentTarget.querySelector('dialog[open], [role=combobox][aria-expanded=true]')) return;
          if (!popup) returnToLauncher(onMinimize);
        }}
      >
        <div
          className={styles.toolbar}
          onPointerDown={(event) => {
            if (
              popup ||
              event.button !== 0 ||
              !event.isPrimary ||
              (event.target as Element).closest('button')
            )
              return;
            cancelAnimation.current?.();
            const node = panel.current!;
            drag.current = {
              id: event.pointerId,
              x: event.clientX - node.offsetLeft,
              y: event.clientY - node.offsetTop,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (start?.id === event.pointerId) move(event.clientX - start.x, event.clientY - start.y);
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        >
          <div
            className={styles.identity}
            data-hint={popup ? undefined : '拖动浮窗，或按方向键移动'}
            tabIndex={popup ? -1 : 0}
            onKeyDown={(event) => {
              if (popup) return;
              const steps: Record<string, [number, number]> = {
                ArrowLeft: [-12, 0],
                ArrowRight: [12, 0],
                ArrowUp: [0, -12],
                ArrowDown: [0, 12],
              };
              const delta = steps[event.key];
              if (!delta) return;
              event.preventDefault();
              const node = panel.current!;
              move(node.offsetLeft + delta[0], node.offsetTop + delta[1]);
            }}
          >
            <span className={styles.orb} aria-hidden="true" data-workbench-avatar="">
              <img src="/images/xiaomeng.png" alt="" draggable={false} />
            </span>
            <span className={styles.name}>
              <b>小梦</b>
              <small className={styles.status}>
                <i />
                <span data-when="idle">AI 对话助手</span>
                <span data-when="think">正在思考…</span>
              </small>
            </span>
          </div>
          {blocked && (
            <span role="alert" className="ly-footnote text-destructive">
              请允许浏览器弹出窗口
            </span>
          )}
          {!popup && viewportWide && (
            <button
              type="button"
              className={styles.tbtn}
              aria-label={expanded ? '收窄为侧边面板' : '展开为大窗口'}
              data-hint={expanded ? '收窄为侧边面板' : '展开为大窗口'}
              onClick={() => {
                position.current = null;
                setExpanded((v) => !v);
              }}
            >
              {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
          )}
          <button type="button" className={styles.tbtn} aria-label={detachTitle} data-hint={detachTitle} onClick={detach}>
            <ExternalLink size={14} className={popup ? 'rotate-180' : ''} />
          </button>
          {!popup && (
            <button type="button" className={styles.tbtn} aria-label="最小化" data-hint="最小化" onClick={() => returnToLauncher(onMinimize)}>
              <Minus size={15} />
            </button>
          )}
          <button type="button" className={styles.tbtn} aria-label="关闭 小梦对话" data-hint="关闭" onClick={() => setClosing(true)}>
            <X size={15} />
          </button>
        </div>
        <AiWorkbench />
        {closing && (
          <ConfirmAction title="关闭小梦？" action="关闭并清除"
            description="关闭会清除当前窗口的会话、待确认内容和模型密钥。已提交的操作不会撤销。要保留内容，请取消后最小化。"
            onCancel={() => setClosing(false)}
            onConfirm={() => { setClosing(false); returnToLauncher(onClose); }} />
        )}
      </section>
  );
}
