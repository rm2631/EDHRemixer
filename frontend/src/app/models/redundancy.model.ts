export interface DeckMetadata {
  publicId: string;
  name: string;
  folder: string;
  format: string | null;
  autoBracket?: number | null;
}

export interface DeckWithCards extends DeckMetadata {
  cards: Record<string, number>;
}

export interface AnalyzedDeck extends DeckWithCards {
  cardCount: number;
  uniqueCardCount: number;
}

export interface DeckPair {
  leftId: string;
  leftName: string;
  rightId: string;
  rightName: string;
  sharedCount: number;
  sharedCards: string[];
  jaccard: number;
  cosine: number;
}

export interface RedundancyReport {
  decks: AnalyzedDeck[];
  pairs: DeckPair[];
}
