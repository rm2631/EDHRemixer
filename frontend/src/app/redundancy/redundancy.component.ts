import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, EventEmitter, OnInit, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { DeckMetadata, DeckPair, DeckWithCards, RedundancyReport } from '../models/redundancy.model';
import { ApiService } from '../services/api.service';

interface FolderCount {
  name: string;
  count: number;
}

interface MatrixCell {
  leftId: string;
  rightId: string;
  pair: DeckPair | undefined;
  color: string;
  textColor: string;
}

interface DeckSummary {
  deck: DeckMetadata;
  comparisons: number;
  average: number | null;
  min: number | null;
  max: number | null;
}

interface BracketCount {
  bracket: number | null;
  label: string;
  count: number;
  color: string;
}

@Component({
  selector: 'app-redundancy',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './redundancy.component.html',
  styleUrl: './redundancy.component.css',
})
export class RedundancyComponent implements OnInit {
  @Output() busyChange = new EventEmitter<boolean>();
  @Output() planDeck = new EventEmitter<DeckMetadata>();
  private stateLoaded = false;
  private pendingSave: Promise<void> = Promise.resolve();

  extract = '';
  collection: DeckMetadata[] = [];
  report: RedundancyReport | null = null;
  fetchFolders = new Set<string>();
  inspectFolders = new Set<string>();
  compareFolders = new Set<string>();
  loading = false;
  progress = '';
  error = '';
  notice = '';
  metric: 'jaccard' | 'cosine' = 'jaccard';
  summaryOrder: 'most' | 'least' = 'most';
  search = '';
  selectedPair: DeckPair | null = null;
  pairs: DeckPair[] = [];
  visiblePairs: DeckPair[] = [];
  inspectDecks: DeckMetadata[] = [];
  compareDecks: DeckMetadata[] = [];
  matrix: MatrixCell[][] = [];
  deckSummaries: DeckSummary[] = [];
  maxSimilarity = 0;
  repeated: { name: string; count: number }[] = [];
  bracketCounts: BracketCount[] = [];
  bracketGradient = 'conic-gradient(#d1d5db 0 100%)';

  constructor(private api: ApiService) {}

  ngOnInit(): void {
    if (this.stateLoaded) return;
    this.stateLoaded = true;
    this.error = '';
    this.notice = '';
    this.extract = '';
    this.selectedPair = null;
    this.api.getRedundancyState().subscribe({
      next: (state) => {
        this.collection = state.collection as DeckMetadata[];
        this.report = state.report as RedundancyReport | null;
        const available = this.folders.map((folder) => folder.name);
        this.fetchFolders = new Set(
          state.fetchFolders ? state.fetchFolders.filter((name) => available.includes(name)) : available
        );
        this.resetReportFilters();
        this.loadUiState();
      },
      error: (error) => {
        this.error = `Could not load saved redundancy data: ${this.errorText(error)}`;
        this.collection = [];
        this.report = null;
        this.fetchFolders = new Set();
        this.resetReportFilters();
        this.loadUiState();
      },
    });
  }

  private loadUiState(): void {
    this.api.getUiState().subscribe({
      next: (state) => {
        if (state['redundancyMetric'] === 'jaccard' || state['redundancyMetric'] === 'cosine') {
          this.metric = state['redundancyMetric'];
        }
        if (typeof state['redundancySearch'] === 'string') {
          this.search = state['redundancySearch'];
        }
        const reportFolders = this.reportFolders.map((folder) => folder.name);
        if (Array.isArray(state['inspectFolders'])) {
          this.inspectFolders = new Set(state['inspectFolders'].filter((name): name is string =>
            typeof name === 'string' && reportFolders.includes(name)));
        }
        if (Array.isArray(state['compareFolders'])) {
          this.compareFolders = new Set(state['compareFolders'].filter((name): name is string =>
            typeof name === 'string' && reportFolders.includes(name)));
        }
        this.recompute();
      },
    });
  }

  private saveUiState(): void {
    this.api.saveUiState({
      redundancyMetric: this.metric,
      redundancySearch: this.search,
      inspectFolders: [...this.inspectFolders],
      compareFolders: [...this.compareFolders],
    }).subscribe();
  }

  private persistState(report: RedundancyReport | null): Promise<void> {
    const state = {
      collection: this.collection,
      report,
      fetchFolders: [...this.fetchFolders],
    };
    const save = this.pendingSave.then(async () => {
      await firstValueFrom(this.api.saveRedundancyState(state));
    });
    this.pendingSave = save.catch(() => {});
    return save;
  }

  private save(): void {
    void this.persistState(this.report).catch((error: unknown) => {
      this.error = `Results are available now, but could not be saved: ${this.errorText(error)}`;
    });
  }

  async clearAnalysis(): Promise<void> {
    this.error = '';
    this.notice = '';
    this.setBusy(true, 'Clearing analysis…');
    try {
      await this.persistState(null);
      this.report = null;
      this.resetReportFilters();
      this.notice = 'Analysis cleared. Your imported collection and folder selection were kept.';
    } catch (error) {
      this.error = `Could not clear the analysis: ${this.errorText(error)}`;
    } finally {
      this.setBusy(false);
    }
  }

  get folders(): FolderCount[] {
    return this.countFolders(this.collection);
  }

  get reportFolders(): FolderCount[] {
    return this.countFolders(this.report?.decks ?? []);
  }

  get selectedFetchCount(): number {
    return this.collection.filter((deck) => this.fetchFolders.has(deck.folder)).length;
  }

  private countFolders(decks: DeckMetadata[]): FolderCount[] {
    const counts = new Map<string, number>();
    for (const deck of decks) counts.set(deck.folder, (counts.get(deck.folder) ?? 0) + 1);
    return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
  }

  private setBusy(loading: boolean, progress = ''): void {
    this.loading = loading;
    this.progress = progress;
    this.busyChange.emit(loading);
  }

  private errorText(error: unknown): string {
    if (error instanceof HttpErrorResponse) return error.error?.error || error.message;
    return error instanceof Error ? error.message : 'An unexpected error occurred.';
  }

  async readFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      this.extract = await file.text();
      this.error = '';
    } catch (error) {
      this.error = `Could not read the file: ${this.errorText(error)}`;
    } finally {
      input.value = '';
    }
  }

  async importCollection(): Promise<void> {
    this.error = '';
    this.notice = '';
    this.setBusy(true, 'Importing deck collection…');
    try {
      const payload: unknown = JSON.parse(this.extract);
      const imported = await firstValueFrom(this.api.importDecks(payload));
      const rawDecks = (payload as { decks: unknown[] }).decks;
      const hasCards = rawDecks.every((deck) =>
        typeof deck === 'object' && deck !== null && 'cards' in deck
      );
      const report = hasCards ? await firstValueFrom(this.api.analyzeDecks(rawDecks)) : null;
      this.collection = imported.decks;
      this.report = report;
      this.fetchFolders = new Set(this.folders.map((folder) => folder.name));
      this.resetReportFilters();
      this.extract = '';
      this.notice = hasCards
        ? `Imported ${imported.decks.length} decks with saved card lists.`
        : `Imported ${imported.decks.length} decks. Choose folders to load their cards.`;
      this.save();
    } catch (error) {
      this.error = `Import failed: ${this.errorText(error)}`;
    } finally {
      this.setBusy(false);
    }
  }

  setFolder(set: Set<string>, name: string, event: Event): void {
    if ((event.target as HTMLInputElement).checked) set.add(name);
    else set.delete(name);
    if (set === this.fetchFolders) {
      this.save();
    } else {
      this.recompute();
      this.saveUiState();
    }
  }

  selectFetchFolders(all: boolean): void {
    this.fetchFolders = new Set(all ? this.folders.map((folder) => folder.name) : []);
    this.save();
  }

  async fetchSelected(): Promise<void> {
    const selected = this.collection.filter((deck) => this.fetchFolders.has(deck.folder));
    if (!selected.length) {
      this.error = 'Select at least one folder to load.';
      return;
    }
    this.error = '';
    this.notice = '';
    this.setBusy(true);
    try {
      const decks: DeckWithCards[] = [];
      for (const deck of selected) {
        this.progress = `Loading ${decks.length + 1} of ${selected.length}: ${deck.name}`;
        decks.push(await firstValueFrom(this.api.fetchDeck(deck)));
      }
      this.progress = 'Analyzing decks…';
      const report = await firstValueFrom(this.api.analyzeDecks(decks));
      this.report = report;
      this.resetReportFilters();
      this.notice = `Analyzed ${decks.length} decks.`;
      this.save();
    } catch (error) {
      this.error = `Loading failed: ${this.errorText(error)} Previous results were kept.`;
    } finally {
      this.setBusy(false);
    }
  }

  private resetReportFilters(): void {
    const folders = this.reportFolders.map((folder) => folder.name);
    this.inspectFolders = new Set(folders);
    this.compareFolders = new Set(folders);
    this.selectedPair = null;
    this.recompute();
  }

  private orient(pair: DeckPair, leftId: string): DeckPair {
    return pair.leftId === leftId ? pair : {
      ...pair, leftId: pair.rightId, rightId: pair.leftId,
      leftName: pair.rightName, rightName: pair.leftName,
    };
  }

  recompute(): void {
    const decks = this.report?.decks ?? [];
    this.inspectDecks = decks.filter((deck) => this.inspectFolders.has(deck.folder));
    this.compareDecks = decks.filter((deck) => this.compareFolders.has(deck.folder));
    const inspect = new Set(this.inspectDecks.map((deck) => deck.publicId));
    const compare = new Set(this.compareDecks.map((deck) => deck.publicId));
    this.pairs = (this.report?.pairs ?? []).filter((pair) =>
      (inspect.has(pair.leftId) && compare.has(pair.rightId)) ||
      (inspect.has(pair.rightId) && compare.has(pair.leftId))
    ).map((pair) => inspect.has(pair.leftId) && compare.has(pair.rightId)
      ? pair : this.orient(pair, pair.rightId));
    this.maxSimilarity = this.pairs.reduce((max, pair) => Math.max(max, pair.jaccard), 0);
    const pairs = new Map(this.pairs.map((pair) => [this.pairKey(pair.leftId, pair.rightId), pair]));
    this.matrix = this.inspectDecks.map((left) => this.compareDecks.map((right) => {
      const pair = left.publicId === right.publicId ? undefined : pairs.get(this.pairKey(left.publicId, right.publicId));
      const intensity = this.maxSimilarity && pair ? pair.jaccard / this.maxSimilarity * 100 : 0;
      return {
        leftId: left.publicId, rightId: right.publicId, pair,
        color: `hsl(${145 + intensity * 0.8}, 55%, ${96 - intensity * 0.48}%)`,
        textColor: intensity >= 91 ? '#fff' : '#000',
      };
    }));
    this.deckSummaries = this.matrix.map((row, index) => {
      const scores = row.flatMap((cell) => cell.pair ? [cell.pair.jaccard] : []);
      return {
        deck: this.inspectDecks[index],
        comparisons: scores.length,
        average: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
        min: scores.length ? scores.reduce((min, score) => Math.min(min, score)) : null,
        max: scores.length ? scores.reduce((max, score) => Math.max(max, score)) : null,
      };
    });
    this.sortDeckSummaries();
    const counts = new Map<string, number>();
    for (const deck of decks.filter((item) => inspect.has(item.publicId))) {
      for (const card of Object.keys(deck.cards)) counts.set(card, (counts.get(card) ?? 0) + 1);
    }
    this.repeated = [...counts].filter(([, count]) => count > 1)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 100);
    this.buildBracketChart(this.inspectDecks);
    if (this.selectedPair) {
      this.selectedPair = pairs.get(this.pairKey(this.selectedPair.leftId, this.selectedPair.rightId)) ?? null;
    }
    this.updateVisiblePairs();
  }

  sortDeckSummaries(): void {
    this.deckSummaries.sort((a, b) => {
      if (a.average === null && b.average !== null) return 1;
      if (a.average !== null && b.average === null) return -1;
      const difference = (a.average ?? 0) - (b.average ?? 0);
      return (this.summaryOrder === 'most' ? -difference : difference)
        || a.deck.name.localeCompare(b.deck.name)
        || a.deck.publicId.localeCompare(b.deck.publicId);
    });
  }

  bracketLabel(deck: DeckMetadata): string {
    return deck.autoBracket == null ? 'Unknown' : `Bracket ${deck.autoBracket}`;
  }

  private buildBracketChart(decks: DeckMetadata[]): void {
    const colors = ['#60a5fa', '#34d399', '#fbbf24', '#fb7185', '#a78bfa', '#9ca3af'];
    const counts = new Map<number | null, number>();
    for (const deck of decks) {
      const bracket = deck.autoBracket == null ? null : deck.autoBracket;
      counts.set(bracket, (counts.get(bracket) ?? 0) + 1);
    }
    this.bracketCounts = [...counts.entries()]
      .sort(([left], [right]) => left === null ? 1 : right === null ? -1 : left - right)
      .map(([bracket, count]) => ({
        bracket,
        label: bracket == null ? 'Unknown' : `Bracket ${bracket}`,
        count,
        color: bracket == null ? '#9ca3af' : (colors[bracket - 1] ?? colors[5]),
      }));
    const total = decks.length;
    if (!total) {
      this.bracketGradient = 'conic-gradient(#d1d5db 0 100%)';
      return;
    }
    let start = 0;
    const stops: string[] = [];
    for (const item of this.bracketCounts) {
      const end = start + item.count / total * 100;
      stops.push(`${item.color} ${start.toFixed(2)}% ${end.toFixed(2)}%`);
      start = end;
    }
    this.bracketGradient = `conic-gradient(${stops.join(', ')})`;
  }

  private pairKey(left: string, right: string): string {
    return [left, right].sort().join('|');
  }

  updateVisiblePairs(): void {
    const query = this.search.trim().toLowerCase();
    this.visiblePairs = this.pairs.filter((pair) => !query ||
      pair.leftName.toLowerCase().includes(query) || pair.rightName.toLowerCase().includes(query) ||
      pair.sharedCards.some((card) => card.includes(query)))
      .sort((a, b) => b[this.metric] - a[this.metric] || b.sharedCount - a.sharedCount).slice(0, 100);
    this.saveUiState();
  }

  showPair(pair: DeckPair | undefined, leftId: string): void {
    if (pair) this.selectedPair = this.orient(pair, leftId);
  }

  folderFor(id: string): string {
    return this.report?.decks.find((deck) => deck.publicId === id)?.folder ?? '';
  }

  addToPlanner(id: string): void {
    const deck = this.report?.decks.find((item) => item.publicId === id);
    if (deck) this.planDeck.emit(deck);
  }
}
