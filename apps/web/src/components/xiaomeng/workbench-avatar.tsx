import styles from './workbench-avatar.module.css';

type Mode = 'idle' | 'think' | 'work' | 'done';

/**
 * 小梦头像：欢迎页居中大图（hero），对话中缩成右上角状态角标（mini），思考/办理动画保留。
 * 2026-12-15 起去掉顶部弧形凹槽，把高度还给对话内容。
 */
export function WorkbenchAvatar({ mode, size = 'hero' }: { mode: Mode; size?: 'hero' | 'mini' }) {
  return (
    <div className={styles.socket} data-mode={mode} data-size={size} data-workbench-avatar="" aria-hidden="true">
      <div className={styles.contact} />
      <div className={styles.character}>
        <div className={styles.face}>
          <i className={styles.eye} />
          <i className={styles.eye} />
        </div>
      </div>
      <div className={styles.thought}>
        <div className={styles.bubble}>
          <i />
          <i />
          <i />
        </div>
      </div>
      <div className={styles.computer}>
        <div className={`${styles.palm} ${styles.left}`} />
        <div className={`${styles.palm} ${styles.right}`} />
        <div className={styles.keyboard} />
        <div className={styles.lid}>
          <i />
        </div>
        <div className={styles.base} />
        <i className={`${styles.taps} ${styles.left}`} />
        <i className={`${styles.taps} ${styles.right}`} />
      </div>
    </div>
  );
}
