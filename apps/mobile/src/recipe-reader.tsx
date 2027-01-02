import { useState } from "react";
import { Button, Pressable, Text, View } from "react-native";
import type { Library } from "./library.ts";
import { styles } from "./styles.ts";

type ReaderSession = { library: Library; canSync: boolean };
export interface ReaderState {
  path: string[];
}
type Redraw = (changes: Partial<ReaderState>) => void;

/** A store session owns its navigation, even when the next login has the same scope. */
export function RecipeReader({ session }: { session: ReaderSession }) {
  const { library } = session;
  const [state, setState] = useState<ReaderState & { library: Library }>({ library, path: [] });
  if (state.library !== library) {
    setState({ library, path: [] });
    return null;
  }
  return renderRecipes(session, state, (changes) => {
    setState((previous) => (previous.library === library ? { ...previous, ...changes } : previous));
  });
}

export function refreshRecipes({ library, canSync }: ReaderSession, redraw: Redraw) {
  if (!canSync || !library.active || library.status === "refreshing") return;
  const request = library.refresh();
  redraw({});
  void request.then((published) => {
    if (library.active) redraw(published ? { path: [] } : {});
  });
}

export function renderRecipes(session: ReaderSession, { path }: ReaderState, redraw: Redraw) {
  const { library, canSync } = session;
  if (!library.active) return null;

  function title(target: string, fallback: string) {
    const saved = library.open(target);
    return saved?.implementation.name ?? saved?.meta?.message ?? fallback;
  }
  function open(target: string) {
    if (library.open(target)) redraw({ path: [...path, target] });
  }

  const id = path.at(-1);
  const recipe = id === undefined ? undefined : library.open(id);
  return (
    <>
      <Text accessibilityRole="header" style={styles.heading}>
        Recipes
      </Text>
      <Button
        title="Refresh recipes"
        disabled={!canSync || library.status === "refreshing"}
        onPress={() => {
          refreshRecipes(session, redraw);
        }}
      />
      {!canSync && <Text style={styles.muted}>Sign in online to refresh recipes.</Text>}
      {library.status === "refreshing" && <Text accessibilityLiveRegion="polite">Refreshing…</Text>}
      {(library.status === "empty" || library.status === "unavailable") && (
        <Text accessibilityLiveRegion="polite" style={styles.message}>
          {library.hasSnapshot
            ? "Refresh unavailable. Showing the last complete library."
            : "No saved library. Connect and refresh recipes to get started."}
        </Text>
      )}
      {recipe !== undefined && id !== undefined ? (
        <View style={styles.card}>
          <Button
            title="Back"
            onPress={() => {
              if (library.active) redraw({ path: path.slice(0, -1) });
            }}
          />
          <Text style={styles.heading}>
            {recipe.implementation.name ?? recipe.meta?.message ?? recipe.implementation.id}
          </Text>
          <Text selectable style={styles.muted}>
            {id}
          </Text>

          {recipe.implementation.raw_ingredients?.map((line, index) => (
            <Text key={index} style={styles.body}>
              {line}
            </Text>
          ))}
          <Text style={styles.label}>Recipe details</Text>
          {recipe.implementation.nodes.map((node) => (
            <Text key={node.id} style={styles.body}>
              {node.kind === "op" ? node.text : `${node.id} · ${node.kind}`}
            </Text>
          ))}

          {Object.entries(recipe.lock).map(([name, target]) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Open pinned ${name}`}
              key={name}
              style={styles.link}
              onPress={() => {
                open(target);
              }}
            >
              <Text style={styles.label}>Open pinned {name} →</Text>
              <Text style={styles.muted}>{title(target, target)}</Text>
            </Pressable>
          ))}
        </View>
      ) : (
        <>
          {library.hasSnapshot && library.refs.length === 0 && (
            <Text style={styles.message}>This household has no recipes yet.</Text>
          )}

          {library.refs.map((ref) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Open ${ref.name}`}
              key={ref.name}
              style={styles.card}
              onPress={() => {
                open(ref.target);
              }}
            >
              <Text style={styles.label}>{title(ref.target, ref.name)}</Text>
              <Text style={styles.muted}>
                {ref.name} · Revision {ref.seq}
              </Text>
            </Pressable>
          ))}
        </>
      )}
    </>
  );
}
