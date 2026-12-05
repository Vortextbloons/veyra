import { createContext, useContext, useEffect, type Dispatch, type ReactNode, type SetStateAction } from "react";

/** Pages publish their header actions; the description lives in the page top bar. */
export const SettingsActionsContext = createContext<Dispatch<SetStateAction<ReactNode>> | null>(null);

export function useSettingsPageActions(actions: ReactNode) {
  const setActions = useContext(SettingsActionsContext);
  useEffect(() => {
    setActions?.(actions);
    return () => setActions?.(null);
  }, [actions, setActions]);
}
