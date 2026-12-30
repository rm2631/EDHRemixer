import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { AppComponent } from './app.component';
import { Collection } from './models/collection.model';
import { ApiService } from './services/api.service';

describe('AppComponent', () => {
  let fixture: ComponentFixture<AppComponent>;
  let app: AppComponent;
  let apiService: jasmine.SpyObj<ApiService>;

  beforeEach(async () => {
    apiService = jasmine.createSpyObj<ApiService>('ApiService', [
      'getDeckName',
      'reshuffle',
      'getCollections',
      'saveCollections',
      'getRedundancyState',
      'saveRedundancyState',
      'getUiState',
      'saveUiState',
      'clearCollectionCache',
    ]);
    apiService.getDeckName.and.returnValue(of({ name: 'Test collection' }));
    apiService.reshuffle.and.returnValue(of({
      summary: { sources: ['Source'], targets: [{ name: 'Target', counts: [2], to_obtain: 1 }] },
      workbook: 'UEs=',
    }));
    apiService.getCollections.and.returnValue(of({ collections: [] }));
    apiService.saveCollections.and.returnValue(of({ collections: [] }));
    apiService.getRedundancyState.and.returnValue(of({ collection: [], report: null, fetchFolders: [] }));
    apiService.saveRedundancyState.and.returnValue(of({}));
    apiService.getUiState.and.returnValue(of({}));
    apiService.saveUiState.and.returnValue(of({}));
    apiService.clearCollectionCache.and.returnValue(of({ status: 'cleared' }));

    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [{ provide: ApiService, useValue: apiService }],
    }).compileComponents();

    fixture = TestBed.createComponent(AppComponent);
    app = fixture.componentInstance;
  });

  it('creates the collection manager', () => {
    expect(app).toBeTruthy();
    expect(app.title).toBe('Collection Manager');
  });

  it('shows active source and target counts', () => {
    app.collections = [
      makeCollection('Source deck', true),
      makeCollection('Target deck', false),
      { ...makeCollection('Paused deck', true), active: false },
    ];

    fixture.detectChanges();

    const summary = fixture.nativeElement.querySelector(
      '.workflow-summary'
    ) as HTMLElement;
    expect(summary.textContent).toContain('Sources');
    expect(summary.textContent).toContain('Targets');
    expect(summary.textContent).toContain('1');
  });

  it('opens the review before submitting a reshuffle', () => {
    app.collections = [
      makeCollection('Source deck', true),
      makeCollection('Target deck', false),
    ];

    app.reshuffle();
    fixture.detectChanges();

    expect(app.showReshuffleReview).toBeTrue();
    expect(apiService.reshuffle).not.toHaveBeenCalled();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('[role="dialog"]')
    ).toBeTruthy();
  });

  it('requires at least one active source and target', () => {
    app.collections = [makeCollection('Source deck', true)];

    app.reshuffle();

    expect(app.showReshuffleReview).toBeFalse();
    expect(app.errorMessage).toBe(
      'At least one collection must be a target.'
    );
    expect(apiService.reshuffle).not.toHaveBeenCalled();
  });

  it('shows the movement summary and lets it be reopened', () => {
    app.workflow = 'planning';
    fixture.detectChanges();
    const dialog = fixture.nativeElement.querySelector('dialog') as HTMLDialogElement;
    const download = spyOn(app, 'downloadReshuffle');

    app.confirmReshuffle();
    fixture.detectChanges();

    expect(dialog.open).toBeTrue();
    expect(download).toHaveBeenCalledTimes(1);
    const rows = dialog.querySelectorAll('tr');
    expect(Array.from(rows[0].cells).map((cell) => cell.textContent?.trim()))
      .toEqual(['Target \\ Source', 'Source', 'To obtain']);
    expect(Array.from(rows[1].cells).map((cell) => cell.textContent?.trim()))
      .toEqual(['Target', '2', '1']);
    dialog.close();
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.form-row button:last-child')?.click();
    expect(dialog.open).toBeTrue();
    dialog.close();
  });

  it('reports a reshuffle failure without opening a summary', () => {
    apiService.reshuffle.and.returnValue(throwError(() => ({ message: 'Network error' })));
    fixture.detectChanges();
    app.confirmReshuffle();
    expect(app.errorMessage).toContain('Network error');
    expect(app.reshuffleResult).toBeNull();
    expect((fixture.nativeElement.querySelector('dialog') as HTMLDialogElement).open).toBeFalse();
  });

  it('keeps a reshuffle error visible after earlier message timers expire', fakeAsync(() => {
    app.successMessage = 'Earlier success';
    app.clearMessages();
    apiService.reshuffle.and.returnValue(throwError(() => ({
      error: { error: 'Moxfield returned HTTP 403 while fetching binder content page 2.' },
    })));
    app.confirmReshuffle();
    tick(6000);
    fixture.detectChanges();
    expect(app.errorMessage).toContain('HTTP 403');
    expect(app.errorMessage).toContain('page 2');
    expect(fixture.nativeElement.querySelector('.alert-error').textContent).toContain('HTTP 403');
    expect(app.loading).toBeFalse();
  }));

  it('clears the cache for the selected collection', () => {
    app.collections = [makeCollection('First', true), makeCollection('Second', false)];
    fixture.detectChanges();
    const buttons = fixture.nativeElement.querySelectorAll('button[aria-label^="Clear cached cards"]') as NodeListOf<HTMLButtonElement>;
    buttons[1].click();
    expect(apiService.clearCollectionCache).toHaveBeenCalledOnceWith(app.collections[1].url);
    expect(app.successMessage).toContain('Second');
    expect(app.loading).toBeFalse();
  });

  it('reports a failure to clear the cache', () => {
    apiService.clearCollectionCache.and.returnValue(throwError(() => ({ message: 'Unavailable' })));
    app.clearCollectionCache(makeCollection('First', true));
    expect(app.errorMessage).toContain('Unavailable');
    expect(app.loading).toBeFalse();
  });

  it('downloads the workbook returned with the summary', () => {
    app.reshuffleResult = {
      summary: { sources: [], targets: [] },
      workbook: 'UEs=',
    };
    const createUrl = spyOn(window.URL, 'createObjectURL').and.returnValue('blob:test');
    const revokeUrl = spyOn(window.URL, 'revokeObjectURL');
    const click = spyOn(HTMLAnchorElement.prototype, 'click');
    app.downloadReshuffle();
    expect(createUrl).toHaveBeenCalled();
    expect((createUrl.calls.mostRecent().args[0] as Blob).size).toBe(2);
    expect(click).toHaveBeenCalled();
    expect(revokeUrl).toHaveBeenCalledWith('blob:test');
  });

  it('adds an analyzed deck to the active planner without duplicates', () => {
    const deck = { publicId: 'abc', name: 'Deck', folder: 'Active', format: null };
    app.addAnalyzedDeck(deck);
    expect(app.workflow).toBe('planning');
    expect(app.collections.length).toBe(1);
    expect(app.collections[0].url).toBe('https://www.moxfield.com/decks/abc');
    expect(app.collections[0].is_source).toBeTrue();
    app.addAnalyzedDeck(deck);
    expect(app.collections.length).toBe(1);
    expect(apiService.saveCollections).toHaveBeenCalled();
  });
});

function makeCollection(name: string, isSource: boolean): Collection {
  return {
    name,
    url: `https://www.moxfield.com/decks/${name}`,
    is_source: isSource,
    priority: 3,
    active: true,
    include_sideboard: false,
  };
}
