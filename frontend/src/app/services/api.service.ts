import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { Collection } from '../models/collection.model';
import { DeckWithCards, DeckMetadata, RedundancyReport } from '../models/redundancy.model';
import { environment } from '../../environments/environment';

@Injectable({
  providedIn: 'root'
})
export class ApiService {
  private apiUrl = environment.apiUrl;

  constructor(private http: HttpClient) { }

  getDeckName(url: string): Observable<{ name: string }> {
    return this.http.post<{ name: string }>(`${this.apiUrl}/api/deck-name`, { url });
  }

  reshuffle(collections: Collection[]): Observable<Blob> {
    return this.http.post(`${this.apiUrl}/api/reshuffle`, collections, {
      responseType: 'blob'
    });
  }

  healthCheck(): Observable<{ status: string }> {
    return this.http.get<{ status: string }>(`${this.apiUrl}/api/health`);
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
