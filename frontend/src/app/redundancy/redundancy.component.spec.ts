import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { of, Subject, throwError } from 'rxjs';
import { DeckMetadata, RedundancyReport } from '../models/redundancy.model';
import { ApiService } from '../services/api.service';
import { RedundancyComponent } from './redundancy.component';

describe('RedundancyComponent', () => {
  let fixture: ComponentFixture<RedundancyComponent>;
  let component: RedundancyComponent;
  let api: jasmine.SpyObj<ApiService>;
  const decks: DeckMetadata[] = [
    { publicId: 'a', name: 'Alpha', folder: 'A', format: null, autoBracket: 1 },
    { publicId: 'b', name: 'Beta', folder: 'B', format: null, autoBracket: 2 },
    { publicId: 'c', name: 'Gamma', folder: 'B', format: null, autoBracket: 2 },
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
    api = jasmine.createSpyObj<ApiService>('ApiService', [
      'importDecks', 'fetchDeck', 'analyzeDecks', 'getRedundancyState', 'saveRedundancyState',
      'getUiState', 'saveUiState'
    ]);
    api.importDecks.and.returnValue(of({ decks }));
    api.fetchDeck.and.callFake((deck) => of({ ...deck, cards: { 'sol ring': 1 } }));
    api.analyzeDecks.and.returnValue(of(report));
    api.getRedundancyState.and.returnValue(of({ collection: [], report: null, fetchFolders: [] }));
    api.saveRedundancyState.and.returnValue(of({}));
    api.getUiState.and.returnValue(of({}));
    api.saveUiState.and.returnValue(of({}));
    await TestBed.configureTestingModule({
      imports: [RedundancyComponent],
      providers: [{ provide: ApiService, useValue: api }],
    }).compileComponents();
    fixture = TestBed.createComponent(RedundancyComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('fetches only chosen folders and restores the saved result', fakeAsync(() => {
    component.extract = JSON.stringify({ decks });
    component.importCollection();
    tick();
    component.fetchFolders.delete('B');
    component.fetchSelected();
    tick();
    expect(api.fetchDeck.calls.allArgs().map(([deck]) => deck.publicId)).toEqual(['a']);
    expect(component.report).toEqual(report);
    expect(component.fetchFolders.has('A')).toBeTrue();
    expect(component.fetchFolders.has('B')).toBeFalse();
    expect(component.report).toEqual(report);
    expect(api.saveRedundancyState).toHaveBeenCalled();
  }));

  it('restores legacy card data without refetching', fakeAsync(() => {
    component.extract = JSON.stringify({ decks: report.decks });
    component.importCollection();
    tick();
    expect(api.analyzeDecks).toHaveBeenCalledWith(report.decks);
    expect(api.fetchDeck).not.toHaveBeenCalled();
    expect(component.report).toEqual(report);
  }));

  it('hides setup after analysis and restores it when the saved report is cleared', fakeAsync(() => {
    component.extract = JSON.stringify({ decks });
    component.importCollection();
    tick();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Analyze deck redundancies');
    expect(fixture.nativeElement.textContent).toContain('Load card lists');

    component.fetchSelected();
    tick();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Analyze deck redundancies');
    expect(fixture.nativeElement.textContent).not.toContain('Load card lists');

    const clearButton = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find((button) => button.textContent?.trim() === 'Clear analysis');
    expect(clearButton).toBeDefined();
    clearButton!.click();
    tick();
    fixture.detectChanges();
    expect(component.report).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Analyze deck redundancies');
    expect(fixture.nativeElement.textContent).toContain('Load card lists');
    expect(api.saveRedundancyState).toHaveBeenCalledWith({
      collection: decks, report: null, fetchFolders: ['A', 'B'],
    });

    api.getRedundancyState.and.returnValue(of({ collection: decks, report: null, fetchFolders: ['A', 'B'] }));
    const restored = TestBed.createComponent(RedundancyComponent);
    restored.detectChanges();
    expect(restored.componentInstance.report).toBeNull();
    expect(restored.nativeElement.textContent).toContain('Load card lists');
  }));

  it('keeps the report visible when clearing fails', fakeAsync(() => {
    component.collection = decks;
    component.report = report;
    api.saveRedundancyState.and.returnValue(
      throwError(() => new HttpErrorResponse({ status: 500, error: { error: 'Storage unavailable' } }))
    );
    component.clearAnalysis();
    tick();
    fixture.detectChanges();
    expect(component.report).toBe(report);
    expect(component.error).toContain('Storage unavailable');
    expect(fixture.nativeElement.textContent).not.toContain('Analyze deck redundancies');
    expect(fixture.nativeElement.textContent).toContain('Clear analysis');
  }));

  it('hides setup when a completed analysis is restored', () => {
    api.getRedundancyState.and.returnValue(of({ collection: decks, report, fetchFolders: ['A', 'B'] }));
    const restored = TestBed.createComponent(RedundancyComponent);
    restored.detectChanges();
    expect(restored.nativeElement.textContent).not.toContain('Analyze deck redundancies');
    expect(restored.nativeElement.textContent).not.toContain('Load card lists');
    expect(restored.nativeElement.textContent).toContain('Clear analysis');
  });

  it('waits for an earlier save before clearing the report', fakeAsync(() => {
    const pending = new Subject<unknown>();
    api.saveRedundancyState.and.returnValues(pending, of({}));
    component.extract = JSON.stringify({ decks: report.decks });
    component.importCollection();
    tick();
    expect(component.report).toEqual(report);
    component.clearAnalysis();
    tick();
    expect(api.saveRedundancyState.calls.count()).toBe(1);
    pending.next({});
    pending.complete();
    tick();
    expect(api.saveRedundancyState.calls.count()).toBe(2);
    expect(component.report).toBeNull();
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

  it('shows auto brackets and summarizes the inspected bracket distribution', () => {
    component.report = report;
    component.inspectFolders = new Set(['A', 'B']);
    component.compareFolders = new Set(['A', 'B']);
    component.recompute();
    expect(component.bracketLabel(report.decks[0])).toBe('Bracket 1');
    expect(component.bracketLabel(report.decks[1])).toBe('Bracket 2');
    expect(component.bracketCounts).toEqual([
      jasmine.objectContaining({ label: 'Bracket 1', count: 1 }),
      jasmine.objectContaining({ label: 'Bracket 2', count: 2 }),
    ]);
    expect(component.bracketGradient).toContain('#34d399');
  });

  it('summarizes each inspected deck against selected comparison decks', () => {
    component.report = {
      ...report,
      pairs: report.pairs.map((pair) => pair.leftId === 'a' && pair.rightId === 'c'
        ? { ...pair, jaccard: 0 } : pair),
    };
    component.inspectFolders = new Set(['A', 'B']);
    component.compareFolders = new Set(['A', 'B']);
    component.recompute();
    expect(component.deckSummaries.map(({ deck, comparisons, average, min, max }) =>
      [deck.name, comparisons, average, min, max])).toEqual([
      ['Beta', 2, 25, 10, 40],
      ['Alpha', 2, 20, 0, 40],
      ['Gamma', 2, 5, 0, 10],
    ]);
    fixture.detectChanges();
    const firstRow = fixture.nativeElement.querySelector('.summary-wrap tbody tr') as HTMLTableRowElement;
    expect(Array.from(firstRow.cells).map((cell) => cell.textContent?.trim()))
      .toEqual(['Beta', 'Bracket 2', '2', '25.0%', '10.0%', '40.0%']);

    component.compareFolders = new Set(['A']);
    component.recompute();
    expect(component.deckSummaries.map(({ deck, comparisons, average, min, max }) =>
      [deck.name, comparisons, average, min, max])).toEqual([
      ['Beta', 1, 40, 40, 40], ['Gamma', 1, 0, 0, 0], ['Alpha', 0, null, null, null],
    ]);
    fixture.detectChanges();
    const order = fixture.nativeElement.querySelector('.panel select') as HTMLSelectElement;
    order.value = 'least';
    order.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(component.deckSummaries.map(({ deck }) => deck.name)).toEqual(['Gamma', 'Beta', 'Alpha']);
    const rows = fixture.nativeElement.querySelectorAll('.summary-wrap tbody tr') as NodeListOf<HTMLTableRowElement>;
    expect(Array.from(rows[0].cells).map((cell) => cell.textContent?.trim()))
      .toEqual(['Gamma', 'Bracket 2', '1', '0.0%', '0.0%', '0.0%']);
    expect(Array.from(rows[2].cells).map((cell) => cell.textContent?.trim()))
      .toEqual(['Alpha', 'Bracket 1', '0', '—', '—', '—']);

    component.inspectFolders.clear();
    component.recompute();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.summary-wrap').textContent).toContain('No inspected decks selected.');
  });
});
