import styles from './ObjectId.module.css';

export function ObjectId({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return <span className={styles.identifier}><span>{label}</span> <code>{value}</code></span>;
}
