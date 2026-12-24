import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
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
    ]);
    apiService.getDeckName.and.returnValue(of({ name: 'Test collection' }));
    apiService.reshuffle.and.returnValue(of(new Blob()));
    apiService.getCollections.and.returnValue(of({ collections: [] }));
    apiService.saveCollections.and.returnValue(of({ collections: [] }));
    apiService.getRedundancyState.and.returnValue(of({ collection: [], report: null, fetchFolders: [] }));
    apiService.saveRedundancyState.and.returnValue(of({}));
    apiService.getUiState.and.returnValue(of({}));
    apiService.saveUiState.and.returnValue(of({}));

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
