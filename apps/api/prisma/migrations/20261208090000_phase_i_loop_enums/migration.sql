-- Phase I: Add ARCHIVED to LoopStatus enum

ALTER TYPE "LoopStatus" ADD VALUE IF NOT EXISTS 'ARCHIVED';
