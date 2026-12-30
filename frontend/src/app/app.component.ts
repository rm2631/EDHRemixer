import { Component, ElementRef, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClientModule } from '@angular/common/http';
import { Collection } from './models/collection.model';
import { ApiService, ReshuffleResult } from './services/api.service';
import { DeckMetadata } from './models/redundancy.model';
import { RedundancyComponent } from './redundancy/redundancy.component';

type SortColumn = 'name' | 'url' | 'type';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule, HttpClientModule, RedundancyComponent],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent {
  @ViewChild('resultsDialog') resultsDialog?: ElementRef<HTMLDialogElement>;
  private messageTimer?: ReturnType<typeof setTimeout>;
  title = 'Collection Manager';
  collections: Collection[] = [];
  url: string = '';
  loading: boolean = false;
  loadingMessage: string = '';
  showReshuffleReview: boolean = false;
  errorMessage: string = '';
  successMessage: string = '';
  sortColumn: SortColumn | null = null;
  sortAscending: boolean = true;
  workflow: 'analysis' | 'planning' = 'analysis';
  analysisLoading = false;
  reshuffleResult: ReshuffleResult | null = null;

  constructor(private apiService: ApiService) {
    this.loadCollections();
    this.loadUiState();
  }

  private loadUiState(): void {
    this.apiService.getUiState().subscribe({
      next: (state) => {
        if (state['workflow'] === 'analysis' || state['workflow'] === 'planning') {
          this.workflow = state['workflow'];
        }
        if (state['sortColumn'] === 'name' || state['sortColumn'] === 'url' || state['sortColumn'] === 'type') {
          this.sortColumn = state['sortColumn'];
        }
        if (typeof state['sortAscending'] === 'boolean') {
          this.sortAscending = state['sortAscending'];
        }
      },
    });
  }

  setWorkflow(workflow: 'analysis' | 'planning'): void {
    this.workflow = workflow;
    this.saveUiState();
  }

  private saveUiState(): void {
    this.apiService.saveUiState({
      workflow: this.workflow,
      sortColumn: this.sortColumn,
      sortAscending: this.sortAscending,
    }).subscribe();
  }

  addAnalyzedDeck(deck: DeckMetadata): void {
    const alreadyAdded = this.collections.some((collection) =>
      collection.url.match(/\/decks\/([^/?#]+)/i)?.[1] === deck.publicId
    );
    if (!alreadyAdded) {
      this.collections.push({
        name: deck.name,
        url: `https://www.moxfield.com/decks/${deck.publicId}`,
        is_source: true,
        priority: 3,
        active: true,
        include_sideboard: false,
      });
      this.saveCollections();
    }
    this.workflow = 'planning';
    this.errorMessage = '';
    this.successMessage = alreadyAdded
      ? `${deck.name} is already in the collection.`
      : `Added ${deck.name} as a source. Adjust its role for your plan.`;
    this.clearMessages();
  }

  get activeSourceCollections(): Collection[] {
    return this.collections.filter(
      (collection) => collection.active && collection.is_source
    );
  }

  get activeTargetCollections(): Collection[] {
    return this.collections.filter(
      (collection) => collection.active && !collection.is_source
    );
  }

  get activeCollectionCount(): number {
    return this.collections.filter((collection) => collection.active).length;
  }

  get inactiveCollectionCount(): number {
    return this.collections.filter((collection) => !collection.active).length;
  }

  private loadCollections(): void {
    this.apiService.getCollections().subscribe({
      next: ({ collections }) => {
        this.collections = collections.map((collection) => ({
          ...collection,
          priority: collection.priority !== undefined ? Number(collection.priority) : 3,
          active: collection.active !== undefined ? collection.active : true,
          include_sideboard:
            collection.include_sideboard !== undefined ? collection.include_sideboard : false,
        }));
      },
      error: (error) => {
        this.errorMessage = `Error loading saved collections: ${error.error?.error || error.message}`;
      },
    });
  }

  private saveCollections(): boolean {
    this.apiService.saveCollections(this.collections).subscribe({
      error: (error) => {
        this.errorMessage = `Could not save collections: ${error.error?.error || error.message}`;
      },
    });
    return true;
  }

  addCollection(): void {
    this.errorMessage = '';
    this.successMessage = '';
    this.showReshuffleReview = false;

    if (!this.url.trim()) {
      this.errorMessage = 'URL cannot be empty.';
      return;
    }

    if (!this.url.toLowerCase().includes('moxfield')) {
      this.errorMessage = 'URL must be a valid Moxfield URL.';
      return;
    }

    this.loading = true;
    this.loadingMessage = 'Looking up collection…';
    this.apiService.getDeckName(this.url).subscribe({
      next: (response) => {
        const newCollection: Collection = {
          name: response.name,
          url: this.url,
          is_source: true,
          priority: 3,
          active: true,
          include_sideboard: false,
        };
        this.collections.push(newCollection);
        this.saveCollections();
        this.url = '';
        this.successMessage = 'Collection added successfully!';
        this.loading = false;
        this.loadingMessage = '';
        this.clearMessages();
      },
      error: (error) => {
        this.errorMessage = `Error fetching deck name: ${
          error.error?.error || error.message
        }`;
        this.loading = false;
        this.loadingMessage = '';
        this.clearMessages();
      },
    });
  }

  deleteCollection(index: number): void {
    const collection = this.sortedCollections()[index];
    const originalIndex = this.collections.indexOf(collection);
    this.collections.splice(originalIndex, 1);
    this.saveCollections();
    this.successMessage = `Deleted ${collection.name}`;
    this.clearMessages();
  }

  clearCollectionCache(collection: Collection): void {
    this.errorMessage = '';
    this.successMessage = '';
    this.loading = true;
    this.loadingMessage = 'Clearing collection cache…';
    this.apiService.clearCollectionCache(collection.url).subscribe({
      next: () => {
        this.loading = false;
        this.loadingMessage = '';
        this.successMessage = `Cleared cached cards for ${collection.name}.`;
        this.clearMessages();
      },
      error: (error) => {
        this.loading = false;
        this.loadingMessage = '';
        this.errorMessage = `Could not clear cache for ${collection.name}: ${error.error?.error || error.message}`;
      },
    });
  }

  toggleType(index: number): void {
    const collection = this.sortedCollections()[index];
    const originalIndex = this.collections.indexOf(collection);
    collection.is_source = !collection.is_source;
    this.collections[originalIndex].is_source = collection.is_source;
    this.saveCollections();
  }

  toggleActive(index: number): void {
    const collection = this.sortedCollections()[index];
    const originalIndex = this.collections.indexOf(collection);
    collection.active = !collection.active;
    this.collections[originalIndex].active = collection.active;
    this.saveCollections();
  }

  toggleSideboard(index: number): void {
    const collection = this.sortedCollections()[index];
    const originalIndex = this.collections.indexOf(collection);
    collection.include_sideboard = !collection.include_sideboard;
    this.collections[originalIndex].include_sideboard =
      collection.include_sideboard;
    this.saveCollections();
  }

  updatePriority(index: number): void {
    const collection = this.sortedCollections()[index];
    const originalIndex = this.collections.indexOf(collection);
    this.collections[originalIndex].priority = collection.priority;
    this.saveCollections();
  }

  reshuffle(): void {
    this.errorMessage = '';
    this.successMessage = '';
    this.showReshuffleReview = false;

    if (this.activeCollectionCount === 0) {
      this.errorMessage =
        'No active collections to process. Activate a collection first.';
      this.clearMessages();
      return;
    }

    if (this.activeSourceCollections.length === 0) {
      this.errorMessage = 'At least one collection must be a source.';
      this.clearMessages();
      return;
    }

    if (this.activeTargetCollections.length === 0) {
      this.errorMessage = 'At least one collection must be a target.';
      this.clearMessages();
      return;
    }

    this.showReshuffleReview = true;
  }

  confirmReshuffle(): void {
    clearTimeout(this.messageTimer);
    this.errorMessage = '';
    this.successMessage = '';
    this.showReshuffleReview = false;
    this.loading = true;
    this.loadingMessage = 'Reshuffling collections…';
    this.apiService.reshuffle(this.collections).subscribe({
      next: (result) => {
        this.reshuffleResult = result;
        this.loading = false;
        this.loadingMessage = '';
        this.openReshuffleSummary();
        this.downloadReshuffle();
        this.successMessage = 'Engine ran successfully! File downloaded.';
        this.clearMessages();
      },
      error: (error) => {
        this.errorMessage = `Error running the engine: ${
          error.error?.error || error.message
        }`;
        this.loading = false;
        this.loadingMessage = '';
      },
    });
  }

  openReshuffleSummary(): void {
    this.resultsDialog?.nativeElement.showModal();
  }

  downloadReshuffle(): void {
    if (!this.reshuffleResult) return;
    const bytes = Uint8Array.from(atob(this.reshuffleResult.workbook), (char) => char.charCodeAt(0));
    const blob = new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'reshuffled.xlsx';
    document.body.appendChild(link);
    link.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(link);
  }

  sortBy(column: SortColumn): void {
    if (this.sortColumn === column) {
      this.sortAscending = !this.sortAscending;
    } else {
      this.sortColumn = column;
      this.sortAscending = true;
    }
    this.saveUiState();
  }

  sortedCollections(): Collection[] {
    if (!this.sortColumn) {
      return this.collections;
    }

    const sorted = [...this.collections];
    sorted.sort((a, b) => {
      let compareValue = 0;

      switch (this.sortColumn) {
        case 'name':
          compareValue = a.name
            .toLowerCase()
            .localeCompare(b.name.toLowerCase());
          break;
        case 'url':
          compareValue = a.url.toLowerCase().localeCompare(b.url.toLowerCase());
          break;
        case 'type':
          compareValue = a.is_source === b.is_source ? 0 : a.is_source ? -1 : 1;
          break;
      }

      return this.sortAscending ? compareValue : -compareValue;
    });

    return sorted;
  }

  clearMessages(): void {
    clearTimeout(this.messageTimer);
    this.messageTimer = setTimeout(() => {
      this.errorMessage = '';
      this.successMessage = '';
    }, 5000);
  }
}
