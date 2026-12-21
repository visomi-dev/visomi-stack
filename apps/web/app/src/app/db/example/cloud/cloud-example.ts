import { DatePipe, NgTemplateOutlet } from '@angular/common';
import type { ElementRef } from '@angular/core';
import { Component, inject, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';

import { CloudWorkspace } from './cloud-workspace';

import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import {
  Alert,
  Badge,
  Button,
  Card,
  DescriptionList,
  Field,
  Fieldset,
  Heading,
  Input,
  Label,
  LinkButton,
  Radio,
  RadioCard,
  Text,
  Textarea,
  Skeleton,
} from '@visomi-stack/web-angular/app/ui';

@Component({
  selector: 'app-cloud-example',
  imports: [
    Skeleton,
    Alert,
    Badge,
    Button,
    Card,
    DatePipe,
    DescriptionList,
    Field,
    Fieldset,
    Heading,
    Input,
    Label,
    LinkButton,
    NavigationHeading,
    NgTemplateOutlet,
    Radio,
    RadioCard,
    RouterLink,
    Text,
    Textarea,
  ],
  providers: [CloudWorkspace],
  templateUrl: './cloud-example.html',
})
export class CloudExample {
  private readonly noteTitle = viewChild<ElementRef<HTMLInputElement>>('noteTitle');

  protected readonly workspace = inject(CloudWorkspace);

  protected focusNoteTitle(): void {
    this.noteTitle()?.nativeElement.focus();
  }

  protected async saveNote(form: HTMLFormElement): Promise<void> {
    const saved = await this.workspace.save();

    if (saved) {
      form.reset();
    }
  }
}
