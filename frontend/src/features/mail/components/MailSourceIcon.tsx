import { BriefcaseBusiness, GraduationCap, Heart, House, Star, Users } from 'lucide-react';

export const SOURCE_ICONS_KEY = 'courrier:mail-source-icons';
export const sourceIcons = { work: BriefcaseBusiness, home: House, team: Users, school: GraduationCap, heart: Heart, star: Star };
export type SourceIcon = keyof typeof sourceIcons;
export type SourceIconValue = SourceIcon | { png: string };
export type SourceIcons = Partial<Record<string, SourceIconValue>>;

export function MailSourceIcon({ value, fallback }: { value?: SourceIconValue; fallback?: string }) {
  if (value && typeof value === 'object' && typeof value.png === 'string' && value.png.startsWith('data:image/png;base64,')) {
    return <img src={value.png} width={22} height={22} alt="" />;
  }
  const Icon = typeof value === 'string' && Object.hasOwn(sourceIcons, value) ? sourceIcons[value] : null;
  return Icon ? <Icon size={18} aria-hidden="true" /> : <>{fallback}</>;
}
