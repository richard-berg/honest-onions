/** A duration for people: "4 h 35 min", "45 min", "30 s". */
export function fmt(sec: number): string {
  const s = Math.round(Math.abs(sec));
  const [h, m, r] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  const parts = [h ? `${h} h` : "", m ? `${m} min` : "", !h && !m ? `${r} s` : ""].filter(Boolean);
  return (sec < 0 ? "-" : "") + parts.join(" ");
}
