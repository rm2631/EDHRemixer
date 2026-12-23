import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of, throwError } from 'rxjs';
import { DeckMetadata, RedundancyReport } from '../models/redundancy.model';
import { ApiService } from '../services/api.service';
import { RedundancyComponent } from './redundancy.component';

describe('RedundancyComponent', () => {
  let fixture: ComponentFixture<RedundancyComponent>;
  let component: RedundancyComponent;
  let api: jasmine.SpyObj<ApiService>;
  const decks: DeckMetadata[] = [
    { publicId: 'a', name: 'Alpha', folder: 'A', format: null },
    { publicId: 'b', name: 'Beta', folder: 'B', format: null },
    { publicId: 'c', name: 'Gamma', folder: 'B', format: null },
  ];
  const report: RedundancyReport = {
    decks: decks.map((deck) => ({ ...deck, cards: { 'sol ring': 1 }, cardCount: 1, uniqueCardCount: 1 })),
    pairs: [
      { leftId: 'a', leftName: 'Alpha', rightId: 'b', rightName: 'Beta', sharedCount: 1, sharedCards: ['sol ring'], jaccard: 40, cosine: 40 },
      { leftId: 'a', leftName: 'Alpha', rightId: 'c', rightName: 'Gamma', sharedCount: 1, sharedCards: ['sol ring'], jaccard: 20, cosine: 20 },
      { leftId: 'b', leftName: 'Beta', rightId: 'c', rightName: 'Gamma', sharedCount: 1, sharedCards: ['sol ring'], jaccard: 10, cosine: 10 },
    ],
  };

  beforeEach(async () => {
    localStorage.removeItem('edhremixer_redundancy_profile_1');
    localStorage.removeItem('edhremixer_redundancy_profile_2');
    api = jasmine.createSpyObj<ApiService>('ApiService', ['importDecks', 'fetchDeck', 'analyzeDecks']);
    api.importDecks.and.returnValue(of({ decks }));
    api.fetchDeck.and.callFake((deck) => of({ ...deck, cards: { 'sol ring': 1 } }));
    api.analyzeDecks.and.returnValue(of(report));
    await TestBed.configureTestingModule({
      imports: [RedundancyComponent],
      providers: [{ provide: ApiService, useValue: api }],
    }).compileComponents();
    fixture = TestBed.createComponent(RedundancyComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    localStorage.removeItem('edhremixer_redundancy_profile_1');
    localStorage.removeItem('edhremixer_redundancy_profile_2');
  });

  it('fetches only chosen folders and restores the result for its profile', fakeAsync(() => {
    component.extract = JSON.stringify({ decks });
    component.importCollection();
    tick();
    component.fetchFolders.delete('B');
    component.fetchSelected();
    tick();
    expect(api.fetchDeck.calls.allArgs().map(([deck]) => deck.publicId)).toEqual(['a']);
    expect(component.report).toEqual(report);
    component.ngOnChanges();
    expect(component.fetchFolders.has('A')).toBeTrue();
    expect(component.fetchFolders.has('B')).toBeFalse();
    expect(component.report).toEqual(report);
    component.profile = 2;
    component.ngOnChanges();
    expect(component.collection).toEqual([]);
    expect(component.report).toBeNull();
  }));

  it('restores legacy card data without refetching', fakeAsync(() => {
    component.extract = JSON.stringify({ decks: report.decks });
    component.importCollection();
    tick();
    expect(api.analyzeDecks).toHaveBeenCalledWith(report.decks);
    expect(api.fetchDeck).not.toHaveBeenCalled();
    expect(component.report).toEqual(report);
  }));

  it('keeps the previous report if a deck fetch fails', fakeAsync(() => {
    component.collection = decks;
    component.report = report;
    component.fetchFolders = new Set(['A', 'B']);
    api.fetchDeck.and.returnValue(throwError(() => new HttpErrorResponse({ status: 502, error: { error: 'Blocked' } })));
    component.fetchSelected();
    tick();
    expect(component.report).toBe(report);
    expect(component.error).toContain('Blocked');
    expect(component.loading).toBeFalse();
  }));

  it('orients pairs and rescales the matrix to the filtered maximum', () => {
    component.report = report;
    component.inspectFolders = new Set(['B']);
    component.compareFolders = new Set(['A']);
    component.recompute();
    expect(component.pairs.map((pair) => [pair.leftName, pair.rightName])).toEqual([
      ['Beta', 'Alpha'], ['Gamma', 'Alpha'],
    ]);
    expect(component.maxSimilarity).toBe(40);
    expect(component.matrix[0][0].color).toBe('hsl(225, 55%, 48%)');
    component.compareFolders = new Set(['B']);
    component.recompute();
    expect(component.maxSimilarity).toBe(10);
    expect(component.matrix[0][1].color).toBe('hsl(225, 55%, 48%)');
    component.compareFolders.clear();
    component.recompute();
    expect(component.maxSimilarity).toBe(0);
    expect(component.pairs).toEqual([]);
  });
});
