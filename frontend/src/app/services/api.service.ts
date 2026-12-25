import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { Collection } from '../models/collection.model';
import { DeckWithCards, DeckMetadata, RedundancyReport } from '../models/redundancy.model';
import { environment } from '../../environments/environment';

export interface ReshuffleResult {
  summary: {
    sources: string[];
    targets: { name: string; counts: number[]; to_obtain: number }[];
  };
  workbook: string;
}

@Injectable({
  providedIn: 'root'
})
export class ApiService {
  private apiUrl = environment.apiUrl;

  constructor(private http: HttpClient) { }

  getDeckName(url: string): Observable<{ name: string }> {
    return this.http.post<{ name: string }>(`${this.apiUrl}/api/deck-name`, { url });
  }

  reshuffle(collections: Collection[]): Observable<ReshuffleResult> {
    return this.http.post<ReshuffleResult>(`${this.apiUrl}/api/reshuffle?format=json`, collections);
  }

  healthCheck(): Observable<{ status: string }> {
    return this.http.get<{ status: string }>(`${this.apiUrl}/api/health`);
  }

  getCollections(): Observable<{ collections: Collection[] }> {
    return this.http.get<{ collections: Collection[] }>(`${this.apiUrl}/api/state/collections`);
  }

  saveCollections(collections: Collection[]): Observable<{ collections: Collection[] }> {
    return this.http.put<{ collections: Collection[] }>(`${this.apiUrl}/api/state/collections`, collections);
  }

  clearCollectionCache(url: string): Observable<{ status: string }> {
    return this.http.post<{ status: string }>(`${this.apiUrl}/api/cache/clear`, { url });
  }

  getRedundancyState(): Observable<{ collection: unknown[]; report: unknown | null; fetchFolders: string[] }> {
    return this.http.get<{ collection: unknown[]; report: unknown | null; fetchFolders: string[] }>(
      `${this.apiUrl}/api/state/redundancy`
    );
  }

  saveRedundancyState(state: unknown): Observable<unknown> {
    return this.http.put(`${this.apiUrl}/api/state/redundancy`, state);
  }

  getUiState(): Observable<Record<string, unknown>> {
    return this.http.get<Record<string, unknown>>(`${this.apiUrl}/api/state/ui`);
  }

  saveUiState(state: Record<string, unknown>): Observable<Record<string, unknown>> {
    return this.http.put<Record<string, unknown>>(`${this.apiUrl}/api/state/ui`, state);
  }

  importDecks(payload: unknown): Observable<{ decks: DeckMetadata[] }> {
    return this.http.post<{ decks: DeckMetadata[] }>(`${this.apiUrl}/api/redundancy/import`, payload);
  }

  fetchDeck(deck: DeckMetadata): Observable<DeckWithCards> {
    return this.http.post<DeckWithCards>(`${this.apiUrl}/api/redundancy/deck`, deck);
  }

  analyzeDecks(decks: unknown): Observable<RedundancyReport> {
    return this.http.post<RedundancyReport>(`${this.apiUrl}/api/redundancy/analyze`, { decks });
  }
}
