import { useState, useEffect } from "react";
import type { CartRef } from "../types/cart";

const STORAGE_KEY = "articlebriefing.selectedCart";

/**
 * Reads/writes the selected cart reference from chrome.storage.local.
 * Any component that calls this hook gets an independent sync on mount.
 * Navigation between routes remounts components, so values are always fresh.
 */
export function useSelectedCart() {
  const [selectedCart, setSelectedCartState] = useState<CartRef | null>(null);
  const [loadingCart, setLoadingCart] = useState(true);

  useEffect(() => {
    chrome.storage.local.get(STORAGE_KEY, (result) => {
      setSelectedCartState(result[STORAGE_KEY] ?? null);
      setLoadingCart(false);
    });
  }, []);

  function setSelectedCart(ref: CartRef | null) {
    setSelectedCartState(ref);
    if (ref) {
      chrome.storage.local.set({ [STORAGE_KEY]: ref });
    } else {
      chrome.storage.local.remove(STORAGE_KEY);
    }
  }

  return { selectedCart, setSelectedCart, loadingCart };
}
